"""Husky Path backend: the AI course-planning assistant for UW ECE (demo prototype).

Run:  uvicorn app:app --reload        (from the backend/ folder)
Docs: http://127.0.0.1:8000/docs
"""
from __future__ import annotations

import os
import re
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from collections import defaultdict, deque

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).parent / ".env")

import ai  # noqa: E402  (load .env before reading keys)
import checks  # noqa: E402

app = FastAPI(title="Husky Path backend", version="0.1.0",
              description="Demo prototype. Course data from the UW catalog; always confirm in MyPlan and with an adviser.")

# The front end may be opened straight from a file (origin "null") or another port, so allow all origins.
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ---------------------------------------------------------------- request shapes

class Profile(BaseModel):
    name: str | None = None
    major: str | None = None
    quarter: str | None = None
    credits: int | float | str | None = 15
    completed: Any = Field(default="", description="'CSE 121, MATH 124 3.5' or a list of codes / {code, grade}")
    in_progress: Any = ""
    goals: str | None = None
    english_comp_done: bool | None = None


class ChatRequest(BaseModel):
    message: str
    profile: Profile = Profile()
    preferences: list[str] = []
    plan: list[str] = Field(default=[], description="Course codes in the student's draft for the target quarter")
    history: list[dict] = Field(default=[], description="Earlier turns: [{role: 'user'|'assistant', text: '...'}]")


class CheckRequest(BaseModel):
    profile: Profile = Profile()
    plan: list[str] = []


# ---------------------------------------------------------------- per-visitor limit
# When the site is public, anyone with the link uses our Gemini quota. Keep each visitor to a fair share.

CHAT_LIMIT = int(os.getenv("CHAT_LIMIT", "20") or 20)      # questions per visitor...
CHAT_WINDOW = int(os.getenv("CHAT_WINDOW", "600") or 600)  # ...per this many seconds
_recent: dict[str, deque] = defaultdict(deque)


def visitor_id(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")   # set by Render's proxy
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "unknown")


def check_limit(request: Request) -> None:
    if CHAT_LIMIT <= 0:
        return
    now, q = time.monotonic(), _recent[visitor_id(request)]
    while q and now - q[0] > CHAT_WINDOW:
        q.popleft()
    if len(q) >= CHAT_LIMIT:
        wait = int(CHAT_WINDOW - (now - q[0])) + 1
        raise HTTPException(429, f"You've asked {CHAT_LIMIT} questions in the last {CHAT_WINDOW // 60} minutes. "
                                 f"Please wait about {max(1, wait // 60)} minute(s) and try again.")
    q.append(now)


# ---------------------------------------------------------------- helpers

QUARTERS = {"A": "Autumn", "W": "Winter", "Sp": "Spring", "S": "Summer"}


def quarters_text(code: str | None) -> str:
    return ", ".join(QUARTERS[q] for q in re.findall(r"Sp|A|W|S", code or ""))


def course_card(code: str, reason: str, student: checks.Student, avoid_friday: bool = False) -> dict:
    c = checks.COURSES[code]
    st = checks.prereq_status(code, student)
    fits, warns = [], []
    label = checks.requirement_label(code, student)
    if label != "Not a listed ECE requirement":
        fits.append(f"Counts toward: {label}")
    if code in student.completed:
        warns.append("You've already completed this course.")
    elif code in student.in_progress:
        warns.append("You're taking this now.")
    elif st["status"] == "met":
        fits.append("Prerequisites met (based on what you entered)")
    elif st["status"] == "no_prereqs":
        fits.append("No prerequisites listed")
    else:
        warns.append("Prerequisites not met yet: " + "; ".join(st["missing"]))
    sec_fits, sec_warns = checks.section_notes(code, student, avoid_friday)
    fits += sec_fits
    warns += sec_warns
    note = checks.timing_note(code, student)
    if note:
        warns.insert(0, note)
    warns += st["notes"]
    if not checks.sections_for(code):
        warns.append(f"Usually offered: {quarters_text(c['offered'])} (not confirmed for a specific quarter)" if c.get("offered")
                     else "Quarters offered not listed in the catalog; check MyPlan")
    credits = c["credits"] if c["credits"] == c["credits_max"] else f"{c['credits']}-{c['credits_max']}"
    return {"code": code, "title": c["title"], "credits": credits, "reason": reason, "reqLabel": label,
            "description": c["description"], "prereq_text": c["prereq_text"], "url": c["url"],
            "offered": c.get("offered"), "fits": fits, "warns": warns,
            "sections": [{**s, "text": checks.section_text(s)} for s in checks.sections_for(code)]}


def shape_reply(raw: dict, student: checks.Student, source: str, avoid_friday: bool = False) -> dict:
    """Validate the AI's answer: keep only real course codes from our data, attach checked facts."""
    cards, dropped = [], []
    for item in (raw.get("courses") or [])[:6]:
        if not isinstance(item, dict):
            continue
        code = checks.normalize_code(item.get("code", ""))
        if code in checks.COURSES and all(cd["code"] != code for cd in cards):
            cards.append(course_card(code, str(item.get("reason", ""))[:400], student, avoid_friday))
        elif item.get("code"):
            dropped.append(str(item.get("code")))
    intro = str(raw.get("intro", ""))[:1200]
    if dropped:
        intro += f" (Removed {', '.join(dropped)}: not in our verified course data.)"
    follow = [str(f)[:120] for f in (raw.get("follow") or []) if f][:3]
    return {"title": str(raw.get("title", "Here's what I found."))[:200], "intro": intro, "cards": cards,
            "follow": follow, "source": source,
            "disclaimer": "Demo prototype. Confirm requirements in DARS/MyPlan and with an ECE adviser."}


# ---------------------------------------------------------------- endpoints

@app.get("/health")
def health():
    return {"ok": True, "courses": len(checks.COURSES),
            "ai_connected": bool(os.getenv("GEMINI_API_KEY", "").strip()),
            "model": os.getenv("GEMINI_MODEL", ai.DEFAULT_MODEL)}


@app.get("/courses")
def list_courses(search: str = ""):
    q = search.lower().strip()
    out = [{"code": c["code"], "title": c["title"], "credits": c["credits"], "label": checks.requirement_label(c["code"])}
           for c in checks.COURSES.values()
           if not q or q in c["code"].lower() or q in c["title"].lower() or q in c["description"].lower()]
    return {"count": len(out), "courses": out}


@app.get("/courses/{code}")
def get_course(code: str):
    norm = checks.normalize_code(code)
    if norm not in checks.COURSES:
        raise HTTPException(404, f"{code} is not in our ECE course data.")
    return {**checks.COURSES[norm], "requirement": checks.requirement_label(norm),
            "sections": [{**s, "text": checks.section_text(s)} for s in checks.sections_for(norm)]}


@app.post("/check")
def check(req: CheckRequest):
    s = checks.student_from_profile(req.profile.model_dump())
    return {"placement": checks.placement_progress(s),
            "graduation": checks.graduation_progress(s),
            "eligible_next": checks.eligible_next(s),
            "plan": checks.check_plan(s, req.plan) if req.plan else None}


@app.post("/chat")
def chat(req: ChatRequest, request: Request):
    if not req.message.strip():
        raise HTTPException(400, "Please type a question.")
    check_limit(request)
    if len(req.message) > 2000:
        raise HTTPException(400, "Please keep questions under 2,000 characters.")
    profile = req.profile.model_dump()
    s = checks.student_from_profile(profile)
    plan = [c for c in (checks.normalize_code(p) for p in req.plan) if c]
    context = ai.build_context(req.message, profile, s, req.preferences, plan)
    started = time.monotonic()
    try:
        raw = ai.call_model(ai.build_prompt(req.message, context, req.history))
        source = "ai"
    except ai.AIUnavailable as e:
        raw = ai.fallback_reply(req.message, context, str(e))
        source = "fallback"
    reply = shape_reply(raw, s, source, checks.wants_no_friday(req.preferences, req.message))
    reply["seconds"] = round(time.monotonic() - started, 1)
    if raw.get("ai_error"):
        reply["ai_error"] = raw["ai_error"]  # for debugging; the front end doesn't need to show it
    reply["placement"] = {"done": context["placement_status"]["done_count"], "total": context["placement_status"]["total"]}
    new_cards = [cd for cd in reply["cards"] if cd["code"] not in s.completed and cd["code"] not in s.in_progress]
    total = sum(checks.credits_of(cd["code"]) for cd in new_cards)
    reply["total_credits"] = total
    picked = checks.pick_sections([cd["code"] for cd in new_cards], checks.wants_no_friday(req.preferences, req.message))
    reply["sections_plan"] = {"quarter": checks.SECTIONS_QUARTER,
                              "suggested": {c: checks.section_text(x) for c, x in picked["assignment"].items()},
                              "time_conflict": picked["conflict"], "friday_free": picked["friday_ok"],
                              "no_section_data": picked["no_sections"]}
    if new_cards and total > s.target_credits + 2:
        reply["workload_warning"] = (f"These courses add up to {total} credits, more than your ~{s.target_credits}-credit "
                                     "target. Pick the ones that matter most for placement.")
    return reply


# Serve the Husky Path front end at http://127.0.0.1:8000/ (the repo's frontend/ folder by default;
# set FRONTEND_DIR in .env to use a different folder). Registered last so the API routes above win.
_frontend = os.getenv("FRONTEND_DIR", "").strip() or str(Path(__file__).resolve().parent.parent / "frontend")
if Path(_frontend).is_dir():
    app.mount("/", StaticFiles(directory=_frontend, html=True), name="frontend")
