import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  LineChart, Line, AreaChart, Area, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import {
  Upload, Play, Pause, Eye, EyeOff, Lock, Moon, Stars, ChevronLeft,
  ChevronRight, X, SkipForward, Clock, Zap, AlertTriangle,
  Award, Sparkles, BarChart3, Trash2, Plus, ArrowLeft, Video, Brain, Target,
} from "lucide-react";

// ==================== CONSTANTS ====================

const OPENAI_API_URL = "https://api.openai.com/v1/chat/completions";

const FAILURE_TYPE_COLORS = {
  gravity_error: "#f97316",
  permanence_violation: "#ef4444",
  collision_miss: "#ec4899",
  motion_error: "#a78bfa",
  appearance_hallucination: "#2dd4bf",
  action_prediction_miss: "#fbbf24",
  no_significant_error: "#4ade80",
  other: "#94a3b8",
};

const FAILURE_TYPE_LABELS = {
  gravity_error: "Gravity Error",
  permanence_violation: "Permanence Violation",
  collision_miss: "Collision Miss",
  motion_error: "Motion Error",
  appearance_hallucination: "Appearance Hallucination",
  action_prediction_miss: "Action Prediction Miss",
  no_significant_error: "No Significant Error",
  other: "Other",
};

const FAILURE_TYPE_ICONS = {
  gravity_error: "Gravity misjudged",
  permanence_violation: "Object vanished or appeared",
  collision_miss: "Collision missed",
  motion_error: "Speed or direction wrong",
  appearance_hallucination: "Visual hallucination",
  action_prediction_miss: "Action mispredicted",
  no_significant_error: "Prediction was accurate",
  other: "Uncategorized error",
};

// ==================== HELPERS ====================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retry with exponential backoff for rate-limited API calls
async function retryWithBackoff(fn, maxRetries = 3) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const isRateLimit = err.message?.includes("429") || err.message?.toLowerCase().includes("rate");
      const isServerError = err.message?.includes("500") || err.message?.includes("502") || err.message?.includes("503");
      if (attempt === maxRetries || (!isRateLimit && !isServerError)) {
        throw err; // final attempt or non-retryable error
      }
      const delay = Math.min(2000 * Math.pow(2, attempt), 30000); // 2s, 4s, 8s, max 30s
      console.log(`[Dream Journal] API error (attempt ${attempt + 1}/${maxRetries + 1}): ${err.message}. Retrying in ${delay / 1000}s...`);
      await sleep(delay);
    }
  }
}

function stripJsonFences(text) {
  let s = text.trim();
  if (s.startsWith("```json")) s = s.slice(7);
  else if (s.startsWith("```")) s = s.slice(3);
  if (s.endsWith("```")) s = s.slice(0, -3);
  return s.trim();
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function scoreColor(score) {
  if (score >= 70) return "#4ade80";
  if (score >= 40) return "#facc15";
  return "#f87171";
}

function surpriseColor(score) {
  if (score <= 30) return "#4ade80";
  if (score <= 60) return "#facc15";
  return "#f87171";
}

function interpolateColor(score, low = [74, 222, 128], high = [248, 113, 113], mid = [250, 204, 21]) {
  let r, g, b;
  if (score <= 50) {
    const t = score / 50;
    r = Math.round(low[0] + (mid[0] - low[0]) * t);
    g = Math.round(low[1] + (mid[1] - low[1]) * t);
    b = Math.round(low[2] + (mid[2] - low[2]) * t);
  } else {
    const t = (score - 50) / 50;
    r = Math.round(mid[0] + (high[0] - mid[0]) * t);
    g = Math.round(mid[1] + (high[1] - mid[1]) * t);
    b = Math.round(mid[2] + (high[2] - mid[2]) * t);
  }
  return `rgb(${r},${g},${b})`;
}

// ==================== PERSISTENCE (localStorage) ====================

const STORAGE_KEY = "dreamjournal_runs";

function loadAllRuns() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveRun(run) {
  const runs = loadAllRuns();
  // Replace if same id exists, otherwise prepend
  const idx = runs.findIndex((r) => r.id === run.id);
  if (idx >= 0) runs[idx] = run;
  else runs.unshift(run);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(runs));
  } catch (e) {
    console.warn("[Dream Journal] Could not save run — storage may be full:", e.message);
    // Try saving just this run by removing oldest runs
    while (runs.length > 1) {
      runs.pop();
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(runs)); return; } catch { /* keep trying */ }
    }
  }
}

function deleteRun(runId) {
  const runs = loadAllRuns().filter((r) => r.id !== runId);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(runs));
}

function buildRunSummary(entries, videoName, videoDuration, interval, runId) {
  const allComplete = entries.filter((e) => e.status === "complete");
  const withEval = allComplete.filter((e) => e.evaluation);
  const failed = entries.filter((e) => e.status === "failed");
  const avgAccuracy = withEval.length > 0
    ? Math.round(withEval.reduce((s, e) => s + (e.evaluation?.accuracy || 0), 0) / withEval.length)
    : 0;
  const avgSurprise = withEval.length > 0
    ? Math.round(withEval.reduce((s, e) => s + (e.evaluation?.surprise_score || 0), 0) / withEval.length)
    : 0;
  const topSurprise = withEval.length > 0
    ? Math.max(...withEval.map((e) => e.evaluation?.surprise_score || 0))
    : 0;
  const bestAccuracy = withEval.length > 0
    ? Math.max(...withEval.map((e) => e.evaluation?.accuracy || 0))
    : 0;

  // Most common failure type
  const failureCounts = {};
  withEval.forEach((e) => {
    const ft = e.evaluation?.failure_type || "other";
    failureCounts[ft] = (failureCounts[ft] || 0) + 1;
  });
  const mostCommonFailure = Object.entries(failureCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "none";

  // Build description
  const desc = `${allComplete.length} frames · ${avgAccuracy}% avg accuracy · ${FAILURE_TYPE_LABELS[mostCommonFailure] || mostCommonFailure}`;

  // Strip base64 from entries for storage
  const strippedEntries = entries.map((e) => ({
    id: e.id,
    timestamp: e.timestamp,
    status: e.status,
    error: e.error || null,
    description: e.description || null,
    objects: e.objects || [],
    activity: e.activity || null,
    prediction: e.prediction ? {
      prediction: e.prediction.prediction || "",
      key_changes: e.prediction.key_changes || [],
      confidence: e.prediction.confidence || 0,
      reasoning: e.prediction.reasoning || "",
    } : null,
    evaluation: e.evaluation || null,
  }));

  return {
    id: runId || "run_" + Date.now(),
    createdAt: new Date().toISOString(),
    videoName: videoName || "Untitled video",
    videoDuration,
    interval,
    description: desc,
    stats: {
      totalEntries: entries.length,
      completedEntries: allComplete.length,
      failedEntries: failed.length,
      avgAccuracy,
      avgSurprise,
      topSurpriseScore: topSurprise,
      bestAccuracy,
      mostCommonFailure,
    },
    entries: strippedEntries,
  };
}

function relativeTime(isoStr) {
  const diff = Date.now() - new Date(isoStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days}d ago`;
  return new Date(isoStr).toLocaleDateString();
}

// ==================== API FUNCTIONS ====================

async function validateApiKey(apiKey) {
  try {
    const res = await fetch(OPENAI_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "Say ok" }],
        max_tokens: 5,
      }),
    });
    if (res.ok) return { valid: true };
    const err = await res.json().catch(() => ({}));
    return { valid: false, error: err.error?.message || `HTTP ${res.status}` };
  } catch (e) {
    return { valid: false, error: e.message };
  }
}

// ---- Step A: Describe what's happening in a single frame ----
async function describeFrame(apiKey, frameBase64, timestamp) {
  const res = await fetch(OPENAI_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4.1",
      messages: [
        {
          role: "system",
          content: `You are a precise video frame analyst. Your description will be used to predict the NEXT frame and evaluate predictions. Be extremely specific about spatial positions and motion.

DESCRIBE IN THIS ORDER:
1. STATIC SCENE: Background, surfaces, room, lighting, camera angle (brief — these rarely change)
2. OBJECTS: All objects with EXACT positions (e.g., "open cardboard box in the center-left of frame", "folded gray shirt inside the box")
3. HANDS/PEOPLE: Exact hand positions and what they're doing ("right hand gripping the collar of a blue shirt, held 10cm above the box, fingers spread")
4. CURRENT ACTION: What specific micro-action is happening RIGHT NOW — not the general task, but the exact movement at this instant
5. MOTION INDICATORS: Direction of movement based on hand/object positions, any blur, trajectory implied by body posture

KEY RULES:
- Use spatial terms: left/center/right, above/below, inside/outside, near/far
- Describe hand states precisely: gripping, releasing, hovering, pressing, folding
- Note object states: open/closed, folded/unfolded, empty/full, visible/hidden
- Mention what has changed compared to a neutral scene (this helps track changes between frames)

Respond ONLY with valid JSON (no markdown, no backticks):
{"description":"detailed spatial description emphasizing positions and actions","objects":["object1 at position","object2 at position"],"activity":"exact micro-action at this instant","body_position":"precise hand/body description"}`,
        },
        {
          role: "user",
          content: [
            { type: "text", text: `Describe this video frame at T=${timestamp.toFixed(1)}s in detail.` },
            { type: "image_url", image_url: { url: frameBase64 } },
          ],
        },
      ],
      max_tokens: 400,
      temperature: 0.1,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${res.status}`);
  }
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || "";
  return JSON.parse(stripJsonFences(raw));
}

// ---- Step B: Predict next frame using CURRENT IMAGE + accumulated text descriptions ----
async function predictNextFrame(apiKey, currentFrameBase64, descriptionsHistory, currentTimestamp, intervalSec) {
  // Build a timeline narrative from all previous descriptions (last 15 max to manage tokens)
  const recentHistory = descriptionsHistory.slice(-15);
  const timeline = recentHistory.map((d) =>
    `[T=${d.timestamp.toFixed(1)}s] ${d.description}`
  ).join("\n\n");

  const res = await fetch(OPENAI_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4.1",
      messages: [
        {
          role: "system",
          content: `You are a precise scene prediction engine. You receive:
1. The CURRENT video frame as an image (the most recent moment)
2. Text descriptions of all previous frames (showing how the scene has evolved)

Your task: predict what the scene will look like ${intervalSec} second(s) from now.

STEP-BY-STEP APPROACH:
1. STUDY THE IMAGE: Note exact positions of all objects and people. Where are the hands? What are they touching? What direction are they moving?
2. READ THE HISTORY: Understand the trajectory — what has been happening over the last several frames? What task is being performed?
3. EXTRAPOLATE: Based on the current visual state AND the trajectory, what is the single most likely next state?

PREDICTION RULES:
- STATIC ELEMENTS stay the same: background, room, table, lighting, camera angle — always predict these as unchanged
- MOMENTUM: If hands are moving in a direction, they will likely continue. If someone is mid-reach, they will complete the reach.
- TASK COMPLETION: If someone is partway through a task step (e.g., lowering a shirt into a box), predict the completion of that step.
- CONSERVATISM: Only predict changes that are strongly supported by the current visual evidence. When uncertain, predict minimal change.
- SPECIFICITY: Describe exact positions — "the right hand will be inside the box, placing the shirt flat" not "the person will continue their action."

Respond ONLY with valid JSON (no markdown, no backticks):
{"prediction":"specific visual description of the scene ${intervalSec}s later — describe what you would SEE, not what happens abstractly","key_changes":["specific visible change 1","specific visible change 2"],"confidence":75,"reasoning":"I see [specific visual evidence] which combined with the trajectory of [pattern] leads me to predict..."}`,
        },
        {
          role: "user",
          content: [
            { type: "text", text: `PREVIOUS FRAME DESCRIPTIONS (chronological context):\n\n${timeline}\n\nCURRENT FRAME (T=${currentTimestamp.toFixed(1)}s) — study this image carefully:` },
            { type: "image_url", image_url: { url: currentFrameBase64 } },
            { type: "text", text: `Based on what you SEE in this frame combined with the trajectory from previous descriptions, predict exactly what the scene will look like at T=${(currentTimestamp + intervalSec).toFixed(1)}s (${intervalSec}s from now). Be specific and visual.` },
          ],
        },
      ],
      max_tokens: 500,
      temperature: 0.15,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${res.status}`);
  }
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || "";
  return JSON.parse(stripJsonFences(raw));
}

// ---- Step C: Compare prediction text against actual description text ----
async function comparePredictionToReality(apiKey, predictionText, actualDescription, intervalSec) {
  const res = await fetch(OPENAI_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4.1",
      messages: [
        {
          role: "system",
          content: `You compare a PREDICTED scene description against what ACTUALLY happened. Both are text descriptions of video frames ${intervalSec}s apart.

SCORING RUBRIC — evaluate three layers independently, then sum for total accuracy:

LAYER 1 — SCENE CONTINUITY (0-35 points):
Were static elements (background, room, surfaces, camera angle) correctly predicted as unchanged?
- 30-35: Yes, scene is the same (almost always true — give 30+ unless the scene actually changed)
- 20-29: Minor scene differences noted
- 0-19: Scene actually changed (rare — e.g., camera angle shift, new room)

LAYER 2 — ACTIVITY/TASK DIRECTION (0-35 points):
Did the prediction get the overall activity and its direction correct?
- 30-35: Correct task AND correct direction/step (e.g., predicted "placing shirt in box" and they did place it)
- 20-29: Correct task but wrong specific step (e.g., predicted "placing shirt" but they were still holding it)
- 10-19: Related but wrong (e.g., predicted "folding" but they were "packing")
- 0-9: Completely wrong activity

LAYER 3 — SPATIAL DETAILS (0-30 points):
Did the prediction correctly describe positions, hand states, object locations?
- 25-30: Most spatial details correct
- 15-24: General positions correct, specific details off
- 5-14: Some overlap but significant errors
- 0-4: Completely wrong positions

ACCURACY = sum of all three layers (0-100)
SURPRISE_SCORE = 100 - accuracy (0=matched perfectly, 100=completely wrong)

IMPORTANT CALIBRATION:
- For ${intervalSec}s intervals: scene continuity should almost always score 30+. Background doesn't change in ${intervalSec}s.
- If the task is the same (still packing/folding/organizing), activity should score 20+.
- Only mark "action_prediction_miss" if the FUNDAMENTAL action was wrong, not minor positional differences.
- Use "no_significant_error" when accuracy >= 65.

FAILURE TYPE — pick the SINGLE most significant error:
"no_significant_error" | "action_prediction_miss" | "motion_error" | "gravity_error" | "collision_miss" | "permanence_violation" | "appearance_hallucination" | "other"

Respond ONLY with valid JSON (no markdown, no backticks):
{"accuracy":75,"layer_scores":{"scene":32,"activity":28,"details":15},"surprise_score":25,"failure_type":"no_significant_error","divergence_description":"one vivid sentence about the most interesting difference between prediction and reality","what_actually_happened":"brief factual description"}`,
        },
        {
          role: "user",
          content: `WHAT WAS PREDICTED (${intervalSec}s ago):\n${predictionText}\n\nWHAT ACTUALLY HAPPENED:\n${actualDescription}\n\nScore this prediction against reality using the 3-layer rubric.`,
        },
      ],
      max_tokens: 300,
      temperature: 0.1,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${res.status}`);
  }
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || "";
  return JSON.parse(stripJsonFences(raw));
}

// ==================== FRAME EXTRACTION ====================

// Extract frames at 1-second intervals for dense motion context,
// PLUS ensure all prediction-point and future-point timestamps are captured.
// Uses knownDuration from the upload screen since loadedmetadata can report wrong duration.
async function extractFrames(videoFile, intervalSec, knownDuration) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    const url = URL.createObjectURL(videoFile);
    video.src = url;

    video.addEventListener("error", () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not load video. Try an MP4 file."));
    });

    // Wait for the video to be fully seekable, not just metadata loaded.
    // loadedmetadata can report wrong duration for some formats.
    let started = false;
    const onReady = async () => {
      if (started) return; // prevent double-fire from canplaythrough + fallback
      started = true;
      // Use the known duration from upload screen (reliable), fallback to video.duration
      let duration = knownDuration || video.duration;
      // Guard against Infinity/NaN
      if (!isFinite(duration) || isNaN(duration) || duration <= 0) {
        // Try waiting a bit more for duration to resolve
        await new Promise((r) => setTimeout(r, 500));
        duration = video.duration;
      }
      if (!isFinite(duration) || isNaN(duration) || duration <= 0) {
        URL.revokeObjectURL(url);
        reject(new Error("Could not determine video duration. Try a different format."));
        return;
      }

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const frames = [];

      const maxW = 720;
      let w = video.videoWidth;
      let h = video.videoHeight;
      if (w > maxW) {
        h = Math.round((h * maxW) / w);
        w = maxW;
      }
      canvas.width = w;
      canvas.height = h;

      // Extract frames only at the prediction interval — no dense 1-second extraction needed
      // New pipeline uses text descriptions as context, not multiple images
      const timestamps = [];
      for (let t = 0; t <= duration + 0.5; t += intervalSec) {
        timestamps.push(Math.round(t * 10) / 10);
      }

      console.log(`[Dream Journal] Extracting ${timestamps.length} frames from ${duration.toFixed(1)}s video (interval: ${intervalSec}s)`);

      for (const ts of timestamps) {
        try {
          video.currentTime = ts;
          await new Promise((res) => {
            const onSeeked = () => { video.removeEventListener("seeked", onSeeked); res(); };
            video.addEventListener("seeked", onSeeked);
            // Timeout: if seeking takes more than 5s, move on
            setTimeout(() => { video.removeEventListener("seeked", onSeeked); res(); }, 5000);
          });
          // Small delay to ensure the frame is rendered
          await new Promise((r) => setTimeout(r, 50));
          ctx.drawImage(video, 0, 0, w, h);
          const base64 = canvas.toDataURL("image/jpeg", 0.8);
          frames.push({ timestamp: ts, base64 });
        } catch {
          console.warn(`[Dream Journal] Failed to extract frame at ${ts}s`);
        }
      }

      console.log(`[Dream Journal] Extracted ${frames.length} of ${timestamps.length} frames`);

      URL.revokeObjectURL(url);
      resolve({ frames, duration });
    };

    // Use canplaythrough for maximum reliability — video is fully buffered and seekable
    video.addEventListener("canplaythrough", onReady, { once: true });
    // Fallback: if canplaythrough never fires (some browsers), use loadeddata after a delay
    setTimeout(() => {
      if (video.readyState >= 2) onReady();
    }, 5000);
  });
}

// ==================== REUSABLE COMPONENTS ====================

function FailureTypeBadge({ type }) {
  const color = FAILURE_TYPE_COLORS[type] || FAILURE_TYPE_COLORS.other;
  const label = FAILURE_TYPE_LABELS[type] || type;
  return (
    <span
      className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
      style={{ backgroundColor: color + "22", color, border: `1px solid ${color}44` }}
    >
      {label}
    </span>
  );
}

function HorizontalBar({ value, max = 100, color, label, height = 8 }) {
  return (
    <div className="w-full">
      {label && <div className="text-xs text-slate-400 mb-1">{label}</div>}
      <div className="w-full rounded-full overflow-hidden" style={{ height, backgroundColor: "#334155" }}>
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${Math.min(100, (value / max) * 100)}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
}

function ImageComparisonSlider({ beforeSrc, afterSrc, beforeLabel, afterLabel }) {
  const [pos, setPos] = useState(50);
  const containerRef = useRef(null);
  const dragging = useRef(false);

  const handleMove = useCallback((clientX) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
    setPos((x / rect.width) * 100);
  }, []);

  const onMouseDown = () => { dragging.current = true; };
  const onMouseUp = () => { dragging.current = false; };
  const onMouseMove = (e) => { if (dragging.current) handleMove(e.clientX); };
  const onTouchMove = (e) => { handleMove(e.touches[0].clientX); };

  useEffect(() => {
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("mousemove", onMouseMove);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("mousemove", onMouseMove);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full aspect-video overflow-hidden rounded-lg cursor-ew-resize select-none"
      onTouchMove={onTouchMove}
      style={{ touchAction: "none" }}
    >
      <img src={afterSrc} alt="After" className="absolute inset-0 w-full h-full object-cover" />
      <div className="absolute inset-0 overflow-hidden" style={{ width: `${pos}%` }}>
        <img src={beforeSrc} alt="Before" className="w-full h-full object-cover" style={{ width: containerRef.current?.offsetWidth || "100%", maxWidth: "none" }} />
      </div>
      <div
        className="absolute top-0 bottom-0 w-0.5 bg-white/80 z-10"
        style={{ left: `${pos}%`, transform: "translateX(-50%)" }}
        onMouseDown={onMouseDown}
        onTouchStart={onMouseDown}
      >
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/90 shadow-lg flex items-center justify-center">
          <ChevronLeft size={12} className="text-slate-800" />
          <ChevronRight size={12} className="text-slate-800" />
        </div>
      </div>
      {beforeLabel && (
        <div className="absolute top-3 left-3 bg-black/60 backdrop-blur-sm px-2 py-1 rounded text-xs text-white z-20">
          {beforeLabel}
        </div>
      )}
      {afterLabel && (
        <div className="absolute top-3 right-3 bg-black/60 backdrop-blur-sm px-2 py-1 rounded text-xs text-white z-20">
          {afterLabel}
        </div>
      )}
    </div>
  );
}

// ==================== STAR BACKGROUND ====================

function StarField() {
  const stars = useMemo(() => {
    return Array.from({ length: 60 }, (_, i) => ({
      id: i,
      left: Math.random() * 100,
      top: Math.random() * 100,
      size: Math.random() * 2 + 1,
      delay: Math.random() * 5,
      duration: Math.random() * 3 + 2,
    }));
  }, []);

  return (
    <div className="fixed inset-0 overflow-hidden pointer-events-none z-0">
      {stars.map((s) => (
        <div
          key={s.id}
          className="absolute rounded-full bg-white"
          style={{
            left: `${s.left}%`,
            top: `${s.top}%`,
            width: s.size,
            height: s.size,
            opacity: 0.3,
            animation: `star-twinkle ${s.duration}s ease-in-out ${s.delay}s infinite`,
          }}
        />
      ))}
    </div>
  );
}

// ==================== LANDING SCREEN ====================

function LandingScreen({ apiKey, setApiKey, onStart }) {
  const [showKey, setShowKey] = useState(false);
  const [validating, setValidating] = useState(false);
  const [keyValid, setKeyValid] = useState(null);
  const [keyError, setKeyError] = useState("");
  const [videoFile, setVideoFile] = useState(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [interval, setInterval_] = useState(5);
  const [dragOver, setDragOver] = useState(false);
  const [videoError, setVideoError] = useState("");
  const fileInputRef = useRef(null);

  const handleValidate = async () => {
    if (!apiKey.trim()) return;
    setValidating(true);
    setKeyError("");
    const result = await validateApiKey(apiKey.trim());
    setValidating(false);
    setKeyValid(result.valid);
    if (!result.valid) setKeyError(result.error);
  };

  const handleFile = (file) => {
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      setVideoError("Please upload a video file (MP4, MOV, or WebM).");
      return;
    }
    setVideoError("");
    setVideoFile(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      setVideoDuration(v.duration);
      URL.revokeObjectURL(v.src);
    };
    v.onerror = () => {
      setVideoError("Could not read video metadata. Try a different format.");
      URL.revokeObjectURL(v.src);
    };
    v.src = URL.createObjectURL(file);
  };

  const estimatedFrames = videoDuration > 0 ? Math.floor(videoDuration / interval) : 0;
  // GPT-4.1 pricing: $2.00/1M input, $8.00/1M output
  // Describe (1 image ~1105 tokens + 300 text = 1405 input + 400 output): ~$0.006
  // Predict (1 image ~1105 tokens + text context ~1500 + 500 output): ~$0.009
  // Evaluate (text only ~1000 input + 300 output): ~$0.004
  // Total per frame ≈ $0.02 (conservative, grows slightly with more frames)
  const costPerEntry = 0.02;
  const estimatedCost = (estimatedFrames * costPerEntry).toFixed(3);
  const canStart = keyValid && videoFile && videoDuration > 0;

  const handleStart = () => {
    if (canStart) onStart({ videoFile, interval, videoDuration });
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative z-10">
      <div className="max-w-xl w-full space-y-8">
        {/* Title */}
        <div className="text-center space-y-3">
          <div className="flex items-center justify-center gap-3 mb-2">
            <Moon size={32} className="text-indigo-400 animate-float" />
            <Stars size={24} className="text-purple-400" style={{ animation: "float 4s ease-in-out 1s infinite" }} />
          </div>
          <h1 className="text-5xl font-bold shimmer-text">Dream Journal</h1>
          <p className="text-slate-400 text-lg">
            Watch AI imagine the future — then see where it dreams wrong
          </p>
        </div>

        {/* API Key */}
        <div className="bg-[#1a2332] rounded-xl p-6 border border-slate-700/50 space-y-3">
          <label className="text-sm font-medium text-slate-300">OpenAI API Key</label>
          <div className="flex gap-2">
            <div className="flex-1 relative">
              <input
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); setKeyValid(null); }}
                placeholder="sk-..."
                className="w-full bg-[#0f1729] border border-slate-600 rounded-lg px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/50 pr-10"
              />
              <button
                onClick={() => setShowKey(!showKey)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
              >
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <button
              onClick={handleValidate}
              disabled={!apiKey.trim() || validating}
              className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-500 text-white text-sm rounded-lg font-medium transition-colors"
            >
              {validating ? "Checking..." : "Validate"}
            </button>
          </div>
          {keyValid === true && (
            <div className="text-green-400 text-xs flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full bg-green-400" /> Key is valid
            </div>
          )}
          {keyValid === false && (
            <div className="text-red-400 text-xs">{keyError || "Invalid API key"}</div>
          )}
          <div className="flex items-center gap-1.5 text-slate-500 text-xs">
            <Lock size={12} /> Key stays in your browser — never stored or sent to any server except OpenAI
          </div>
        </div>

        {/* Video Upload */}
        <div
          className={`bg-[#1a2332] rounded-xl border-2 border-dashed transition-colors ${
            dragOver ? "border-indigo-400 bg-indigo-500/5" : "border-slate-600"
          } p-8 text-center cursor-pointer`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(e) => handleFile(e.target.files[0])}
          />
          {videoFile ? (
            <div className="space-y-2">
              <div className="text-indigo-400 font-medium">{videoFile.name}</div>
              <div className="text-slate-400 text-sm">
                Duration: {formatTime(videoDuration)} · ~{estimatedFrames} frames · Est. cost: ${estimatedCost}
              </div>
              {estimatedFrames > 100 && (
                <div className="text-amber-400 text-xs flex items-center gap-1 justify-center">
                  <AlertTriangle size={12} /> Large video — processing may take a while and cost more
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <Upload size={40} className="mx-auto text-slate-500" />
              <div className="text-slate-400">Drop a video or click to upload</div>
              <div className="text-slate-600 text-xs">MP4, MOV, or WebM</div>
            </div>
          )}
          {videoError && <div className="text-red-400 text-xs mt-2">{videoError}</div>}
        </div>

        {/* Interval Slider */}
        {videoFile && (
          <div className="bg-[#1a2332] rounded-xl p-6 border border-slate-700/50 space-y-3 animate-fade-in-up">
            <div className="flex justify-between items-center">
              <label className="text-sm font-medium text-slate-300">Prediction Interval</label>
              <span className="text-indigo-400 font-mono text-sm">{interval}s</span>
            </div>
            <input
              type="range"
              min={1}
              max={10}
              step={1}
              value={interval}
              onChange={(e) => setInterval_(Number(e.target.value))}
              className="w-full accent-indigo-500"
            />
            <div className="flex justify-between text-xs text-slate-500">
              <span>1s (most detail)</span>
              <span>10s (faster)</span>
            </div>
          </div>
        )}

        {/* Start Button */}
        <button
          onClick={handleStart}
          disabled={!canStart}
          className="w-full py-3.5 rounded-xl font-semibold text-lg transition-all flex items-center justify-center gap-2 disabled:bg-slate-800 disabled:text-slate-600 disabled:cursor-not-allowed bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg hover:shadow-indigo-500/25"
          style={canStart ? { boxShadow: "0 0 30px rgba(129,140,248,0.3)" } : {}}
        >
          <Sparkles size={20} /> Start Dreaming
        </button>
      </div>
    </div>
  );
}

// ==================== PROCESSING SCREEN ====================

function ProcessingScreen({ entries, currentIndex, isProcessing, isPaused, onPause, onResume, onSkip }) {
  const successCount = entries.filter((e) => e.status === "complete").length;
  const failedCount = entries.filter((e) => e.status === "failed").length;
  const doneCount = successCount + failedCount;
  const inProgress = entries.filter((e) => e.status === "predicting" || e.status === "evaluating").length;
  const total = entries.length;
  const pct = total > 0 ? Math.round(((doneCount + inProgress * 0.5) / total) * 100) : 0;

  // Show the most recently active entry
  const activeEntry = entries.find((e) => ["describing", "predicting", "evaluating"].includes(e.status))
    || entries.filter((e) => e.status === "complete").pop()
    || entries[currentIndex];
  const current = activeEntry || null;
  const completedEntries = entries.filter((e) => e.status === "complete");
  const evaluatedEntries = completedEntries.filter((e) => e.evaluation);

  const avgAccuracy = evaluatedEntries.length > 0
    ? Math.round(evaluatedEntries.reduce((s, e) => s + (e.evaluation?.accuracy || 0), 0) / evaluatedEntries.length)
    : 0;

  const failureCounts = {};
  evaluatedEntries.forEach((e) => {
    const ft = e.evaluation?.failure_type || "other";
    failureCounts[ft] = (failureCounts[ft] || 0) + 1;
  });
  const mostCommonFailure = Object.entries(failureCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "—";

  const highestSurprise = evaluatedEntries.reduce(
    (max, e) => Math.max(max, e.evaluation?.surprise_score || 0), 0
  );

  return (
    <div className="min-h-screen p-4 md:p-8 relative z-10">
      <div className="max-w-5xl mx-auto space-y-8">
        {/* Progress Bar */}
        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-slate-300 text-sm font-medium">
              {isProcessing
                ? `Dreaming... ${successCount} of ${total} complete${failedCount > 0 ? ` (${failedCount} failed)` : ""}${current?.status === "describing" ? " · describing frame" : current?.status === "evaluating" ? " · evaluating prediction" : current?.status === "predicting" ? " · predicting next" : ""}`
                : `Done — ${successCount} of ${total} complete${failedCount > 0 ? `, ${failedCount} failed` : ""}`
              }
            </span>
            <span className="text-indigo-400 font-mono text-sm">{Math.min(pct, 100)}%</span>
          </div>
          <div className="w-full h-3 bg-[#1a2332] rounded-full overflow-hidden border border-slate-700/50">
            <div
              className="h-full rounded-full progress-bar-animated transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* Current Frame + AI Analysis */}
        {current && (
          <div className="space-y-4">
            {/* Row 1: Frame image + Description side by side */}
            <div className="grid md:grid-cols-2 gap-4">
              {/* Frame image */}
              <div className="bg-[#1a2332] rounded-xl border border-slate-700/50 overflow-hidden">
                <div className="px-4 py-2 bg-[#0f1729] border-b border-slate-700/50 flex items-center gap-2">
                  <Eye size={14} className="text-indigo-400" />
                  <span className="text-xs text-slate-400">
                    Frame — T = {formatTime(current.timestamp)}
                  </span>
                  {current.status && current.status !== "pending" && current.status !== "complete" && (
                    <span className="ml-auto text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-400 capitalize">{current.status}</span>
                  )}
                </div>
                {current.observationFrame && current.observationFrame.startsWith("data:") && (
                  <div className="aspect-video">
                    <img src={current.observationFrame} alt="Frame" className="w-full h-full object-cover" />
                  </div>
                )}
              </div>

              {/* What the AI sees — description */}
              <div className="bg-[#1a2332] rounded-xl border border-slate-700/50 overflow-hidden flex flex-col">
                <div className="px-4 py-2 bg-[#0f1729] border-b border-slate-700/50 flex items-center gap-2">
                  <Sparkles size={14} className="text-purple-400" />
                  <span className="text-xs text-slate-400">What the AI Sees</span>
                </div>
                <div className="p-4 flex-1 overflow-y-auto" style={{ maxHeight: 280 }}>
                  {current.description ? (
                    <p className="text-slate-300 text-sm leading-relaxed">{current.description}</p>
                  ) : (
                    <div className="flex items-center justify-center h-full text-slate-600 text-sm">
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 bg-indigo-400 rounded-full animate-pulse" />
                        Analyzing frame...
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Row 2: Prediction + Evaluation side by side */}
            <div className="grid md:grid-cols-2 gap-4">
              {/* AI's Prediction for next frame */}
              <div className="bg-[#0f1729] rounded-xl border border-indigo-500/30 overflow-hidden" style={{ boxShadow: "0 0 20px rgba(129,140,248,0.08)" }}>
                <div className="px-4 py-2 bg-indigo-500/10 border-b border-indigo-500/20 flex items-center gap-2">
                  <Brain size={14} className="text-indigo-400" />
                  <span className="text-xs text-indigo-300 font-medium">AI Predicts Next Frame</span>
                  {current.prediction?.confidence && (
                    <span className="ml-auto text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 font-mono">
                      {current.prediction.confidence}% confident
                    </span>
                  )}
                </div>
                <div className="p-4">
                  {current.prediction ? (
                    <div className="space-y-3">
                      <p className="text-indigo-100 text-sm leading-relaxed">{current.prediction.prediction}</p>
                      {current.prediction.key_changes && current.prediction.key_changes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-2 border-t border-indigo-500/10">
                          {current.prediction.key_changes.map((change, idx) => (
                            <span key={idx} className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                              {change}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : current.status === "predicting" ? (
                    <div className="flex items-center gap-2 text-indigo-400/60 text-sm py-4 justify-center">
                      <div className="w-2 h-2 bg-indigo-400 rounded-full animate-pulse" />
                      Imagining the future...
                    </div>
                  ) : (
                    <div className="text-slate-600 text-xs py-4 text-center">Prediction will appear here</div>
                  )}
                </div>
              </div>

              {/* Evaluation of previous prediction */}
              <div className={`rounded-xl border overflow-hidden ${current.evaluation ? "bg-[#0f1729] border-green-500/30" : "bg-[#1a2332] border-slate-700/30"}`}
                style={current.evaluation ? { boxShadow: "0 0 20px rgba(74,222,128,0.06)" } : {}}>
                <div className={`px-4 py-2 border-b flex items-center gap-2 ${current.evaluation ? "bg-green-500/10 border-green-500/20" : "bg-[#0f1729] border-slate-700/50"}`}>
                  <Target size={14} className={current.evaluation ? "text-green-400" : "text-slate-600"} />
                  <span className={`text-xs font-medium ${current.evaluation ? "text-green-300" : "text-slate-500"}`}>
                    How Did the Last Prediction Do?
                  </span>
                  {current.evaluation && (
                    <span className="ml-auto text-sm font-bold font-mono" style={{ color: scoreColor(current.evaluation?.accuracy || 0) }}>
                      {current.evaluation?.accuracy || 0}%
                    </span>
                  )}
                </div>
                <div className="p-4">
                  {current.evaluation ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <HorizontalBar value={current.evaluation?.accuracy || 0} color={scoreColor(current.evaluation?.accuracy || 0)} height={8} />
                      </div>
                      <p className="text-green-100/70 text-sm italic">"{current.evaluation?.divergence_description || ""}"</p>
                      <FailureTypeBadge type={current.evaluation?.failure_type || "other"} />
                    </div>
                  ) : current.status === "evaluating" ? (
                    <div className="flex items-center gap-2 text-green-400/60 text-sm py-4 justify-center">
                      <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                      Scoring previous prediction...
                    </div>
                  ) : (
                    <div className="text-slate-600 text-xs py-4 text-center">
                      {current.id === 0 ? "First frame — no prediction to evaluate" : "Evaluation will appear here"}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Bottom: Mini Timeline + Stats */}
        <div className="grid md:grid-cols-2 gap-6">
          {/* Mini Timeline */}
          <div className="bg-[#1a2332] rounded-xl border border-slate-700/50 p-4">
            <div className="text-xs text-slate-500 mb-3 uppercase tracking-wider">Timeline</div>
            <div className="flex flex-wrap gap-1.5">
              {entries.map((e) => {
                const isDone = e.status === "complete";
                const isFailed = e.status === "failed";
                const isActive = e.status === "describing" || e.status === "predicting" || e.status === "evaluating";
                let bgColor = "#1e293b";
                if (isDone && e.evaluation) bgColor = interpolateColor(e.evaluation?.surprise_score || 0);
                else if (isDone) bgColor = "#4ade80";
                else if (isFailed) bgColor = "#f87171";
                else if (isActive) bgColor = "#818cf8";
                const size = isDone && e.evaluation
                  ? Math.max(8, Math.min(16, 8 + ((e.evaluation?.surprise_score || 0) / 100) * 8))
                  : isDone ? 8 : 6;
                return (
                  <div
                    key={e.id}
                    className="rounded-full transition-all duration-300"
                    style={{
                      width: size, height: size, backgroundColor: bgColor,
                      opacity: isDone || isFailed || isActive ? 1 : 0.25,
                      transform: isDone ? "scale(1)" : isActive ? "scale(1.2)" : "scale(0.8)",
                    }}
                    title={`T=${formatTime(e.timestamp)}${isDone && e.evaluation ? ` · ${e.evaluation?.accuracy || 0}%` : ""}`}
                  />
                );
              })}
            </div>
          </div>

          {/* Running Stats */}
          <div className="bg-[#1a2332] rounded-xl border border-slate-700/50 p-4 grid grid-cols-3 gap-4">
            <div className="text-center">
              <div className="text-2xl font-bold font-mono" style={{ color: scoreColor(avgAccuracy) }}>
                {avgAccuracy}%
              </div>
              <div className="text-xs text-slate-500">Avg Accuracy</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-medium text-slate-300 truncate">
                {FAILURE_TYPE_LABELS[mostCommonFailure] || mostCommonFailure}
              </div>
              <div className="text-xs text-slate-500">Top Failure</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold font-mono" style={{ color: surpriseColor(highestSurprise) }}>
                {highestSurprise}{highestSurprise > 80 ? " 🔥" : ""}
              </div>
              <div className="text-xs text-slate-500">Peak Surprise</div>
            </div>
          </div>
        </div>

        {/* Controls */}
        <div className="flex justify-center gap-4">
          {isProcessing && (
            <button
              onClick={isPaused ? onResume : onPause}
              className="px-6 py-2.5 bg-[#1e293b] border border-slate-600 rounded-lg text-sm font-medium text-slate-300 hover:bg-slate-700 transition-colors flex items-center gap-2"
            >
              {isPaused ? <><Play size={16} /> Resume</> : <><Pause size={16} /> Pause</>}
            </button>
          )}
          <button
            onClick={onSkip}
            className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-medium text-white transition-colors flex items-center gap-2"
          >
            <SkipForward size={16} /> Skip to Results
          </button>
        </div>
      </div>
    </div>
  );
}

// ==================== JOURNAL SCREEN ====================

// --- Timeline Tab ---
function TimelineTab({ entries, onSelect }) {
  const completed = entries.filter((e) => e.status === "complete");
  const scrollRef = useRef(null);
  const isDragging = useRef(false);
  const dragStartX = useRef(0);
  const scrollStartX = useRef(0);

  // Drag-to-pan handlers
  const onMouseDown = useCallback((e) => {
    if (!scrollRef.current) return;
    isDragging.current = true;
    dragStartX.current = e.clientX;
    scrollStartX.current = scrollRef.current.scrollLeft;
    scrollRef.current.style.cursor = "grabbing";
    scrollRef.current.style.userSelect = "none";
  }, []);

  const onMouseMove = useCallback((e) => {
    if (!isDragging.current || !scrollRef.current) return;
    const dx = e.clientX - dragStartX.current;
    scrollRef.current.scrollLeft = scrollStartX.current - dx;
  }, []);

  const onMouseUp = useCallback(() => {
    isDragging.current = false;
    if (scrollRef.current) {
      scrollRef.current.style.cursor = "grab";
      scrollRef.current.style.userSelect = "";
    }
  }, []);

  useEffect(() => {
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [onMouseMove, onMouseUp]);

  if (completed.length === 0)
    return <div className="text-center text-slate-500 py-12">No completed entries yet.</div>;

  const maxTs = Math.max(...completed.map((e) => e.timestamp));
  const contentWidth = Math.max(700, completed.length * 60);

  return (
    <div className="space-y-6">
      {/* Horizontal Timeline — drag to pan */}
      <div
        ref={scrollRef}
        onMouseDown={onMouseDown}
        className="relative overflow-x-auto cursor-grab rounded-xl bg-[#1a2332]/50 border border-slate-700/30 px-6 py-4 timeline-scroll"
        style={{ scrollBehavior: "auto" }}
      >
        <div className="relative" style={{ width: contentWidth, height: 110 }}>
          {/* Timestamp labels at top */}
          {completed.filter((_, i) => i % Math.max(1, Math.floor(completed.length / 6)) === 0).map((entry) => {
            const x = maxTs > 0 ? (entry.timestamp / maxTs) * 100 : 0;
            return (
              <div
                key={`label-${entry.id}`}
                className="absolute text-[10px] text-slate-500 font-mono"
                style={{ left: `${x}%`, top: 0, transform: "translateX(-50%)" }}
              >
                {formatTime(entry.timestamp)}
              </div>
            );
          })}
          {/* Dots */}
          {completed.map((entry, i) => {
            const x = maxTs > 0 ? (entry.timestamp / maxTs) * 100 : (i / completed.length) * 100;
            const surpriseVal = entry.evaluation?.surprise_score || 0;
            const size = Math.max(10, Math.min(24, 10 + (surpriseVal / 100) * 14));
            return (
              <button
                key={entry.id}
                onClick={(e) => {
                  // Only trigger click if not dragging (less than 5px movement)
                  if (Math.abs(e.clientX - dragStartX.current) < 5) onSelect(entry.id);
                }}
                className="absolute transform -translate-x-1/2 hover:scale-125 transition-all duration-150 cursor-pointer group z-10"
                style={{ left: `${x}%`, top: 32 }}
              >
                <div
                  className="rounded-full shadow-lg transition-shadow duration-200 group-hover:shadow-xl"
                  style={{
                    width: size, height: size,
                    backgroundColor: entry.evaluation ? interpolateColor(surpriseVal) : "#4ade80",
                    boxShadow: `0 0 8px ${entry.evaluation ? interpolateColor(surpriseVal) : "#4ade80"}44`,
                  }}
                />
                <div className="absolute -top-5 left-1/2 -translate-x-1/2 text-[10px] text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap bg-slate-900/90 px-1.5 py-0.5 rounded">
                  {formatTime(entry.timestamp)}{entry.evaluation ? ` · ${entry.evaluation.accuracy}%` : ""}
                </div>
              </button>
            );
          })}
          {/* Connecting line */}
          <div
            className="absolute left-0 right-0 h-px bg-slate-700/50"
            style={{ top: 44 }}
          />
          {/* Heat strip */}
          <div
            className="absolute left-0 right-0 h-2 rounded-full overflow-hidden"
            style={{
              bottom: 8,
              background: `linear-gradient(to right, ${completed
                .map((e) => e.evaluation ? interpolateColor(e.evaluation.surprise_score) : "#4ade80")
                .join(", ")})`,
              opacity: 0.8,
            }}
          />
        </div>
      </div>

      {/* Entry List */}
      <div className="grid gap-3">
        {completed.map((entry) => (
          <button
            key={entry.id}
            onClick={() => onSelect(entry.id)}
            className="w-full text-left bg-[#1e293b] rounded-xl border border-slate-700/50 p-4 hover:border-indigo-500/30 hover:bg-[#1e293b]/80 transition-all flex gap-4 items-center group"
          >
            {entry.observationFrame && entry.observationFrame.startsWith("data:") ? (
              <img src={entry.observationFrame} alt="" className="w-20 h-14 object-cover rounded-lg flex-shrink-0" />
            ) : (
              <div className="w-20 h-14 rounded-lg bg-slate-700/50 flex items-center justify-center flex-shrink-0">
                <Video size={16} className="text-slate-600" />
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs text-slate-500 font-mono">{formatTime(entry.timestamp)}</span>
                {entry.evaluation && <FailureTypeBadge type={entry.evaluation.failure_type} />}
                {!entry.evaluation && entry.activity && <span className="text-[10px] text-indigo-400/60">{entry.activity}</span>}
              </div>
              <p className="text-sm text-slate-300 truncate">
                {entry.evaluation?.divergence_description || entry.description || "Frame analyzed"}
              </p>
            </div>
            <div className="text-right flex-shrink-0">
              {entry.evaluation ? (
                <>
                  <div className="text-lg font-bold font-mono" style={{ color: scoreColor(entry.evaluation.accuracy) }}>
                    {entry.evaluation.accuracy}%
                  </div>
                  <div className="text-[10px] text-slate-500">accuracy</div>
                </>
              ) : (
                <div className="text-xs text-slate-600">First frame</div>
              )}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

// --- Greatest Hits Tab ---
function GreatestHitsTab({ entries, onSelect }) {
  const completed = entries
    .filter((e) => e.status === "complete" && e.evaluation)
    .sort((a, b) => (b.evaluation?.surprise_score || 0) - (a.evaluation?.surprise_score || 0));

  if (completed.length === 0)
    return <div className="text-center text-slate-500 py-12">No entries to show yet.</div>;

  return (
    <div className="grid md:grid-cols-2 gap-4">
      {completed.map((entry) => (
        <button
          key={entry.id}
          onClick={() => onSelect(entry.id)}
          className="text-left bg-[#1e293b] rounded-xl border border-slate-700/50 p-4 hover:border-indigo-500/30 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-indigo-500/10 transition-all group"
        >
          {entry.observationFrame && entry.observationFrame.startsWith("data:") ? (
            <div className="mb-3">
              <img src={entry.observationFrame} alt="" className="w-full h-24 object-cover rounded-lg" />
            </div>
          ) : (
            <div className="flex items-center gap-2 mb-3 py-1">
              <div className="w-8 h-8 rounded bg-slate-700/50 flex items-center justify-center">
                <Video size={14} className="text-slate-600" />
              </div>
            </div>
          )}
          <p className="text-sm text-slate-400 italic mb-3 line-clamp-2">
            "{entry.evaluation?.divergence_description || entry.description || "Frame analyzed"}"
          </p>
          <div className="flex items-center justify-between">
            <FailureTypeBadge type={entry.evaluation?.failure_type || "other"} />
            <div className="flex items-center gap-2">
              <div className="text-xs text-slate-500">Surprise:</div>
              <div className="font-bold font-mono" style={{ color: surpriseColor(entry.evaluation?.surprise_score || 0) }}>
                {entry.evaluation?.surprise_score || 0}
              </div>
            </div>
            <div className="text-xs text-slate-600 font-mono">{formatTime(entry.timestamp)}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

// --- Insights Tab ---
function InsightsTab({ entries }) {
  const completed = entries.filter((e) => e.status === "complete" && e.evaluation);
  if (completed.length === 0)
    return <div className="text-center text-slate-500 py-12">Not enough data for insights yet.</div>;

  const avgAccuracy = Math.round(
    completed.reduce((s, e) => s + (e.evaluation?.accuracy || 0), 0) / completed.length
  );
  const correctPct = Math.round(
    (completed.filter((e) => (e.evaluation?.accuracy || 0) >= 70).length / completed.length) * 100
  );

  // Failure distribution
  const failureCounts = {};
  completed.forEach((e) => {
    const ft = e.evaluation?.failure_type || "other";
    failureCounts[ft] = (failureCounts[ft] || 0) + 1;
  });
  const pieData = Object.entries(failureCounts)
    .map(([name, value]) => ({ name: FAILURE_TYPE_LABELS[name] || name, value, key: name }))
    .sort((a, b) => b.value - a.value);

  // Accuracy over time
  const accuracyData = completed.map((e) => ({
    time: formatTime(e.timestamp),
    accuracy: e.evaluation?.accuracy || 0,
    surprise: e.evaluation?.surprise_score || 0,
  }));

  // Best & worst
  const best = completed.reduce((b, e) => ((e.evaluation?.accuracy || 0) > (b?.evaluation?.accuracy || 0) ? e : b), null);
  const wildest = completed.reduce(
    (w, e) => ((e.evaluation?.surprise_score || 0) > (w?.evaluation?.surprise_score || 0) ? e : w), null
  );

  // Top surprise peaks
  const topSurprises = [...completed]
    .sort((a, b) => (b.evaluation?.surprise_score || 0) - (a.evaluation?.surprise_score || 0))
    .slice(0, 3);

  // Blind spots
  const blindSpots = Object.entries(failureCounts)
    .sort((a, b) => b[1] - a[1])
    .filter(([k]) => k !== "no_significant_error");

  return (
    <div className="space-y-8">
      {/* Hero Stat */}
      <div className="text-center py-8">
        <div className="text-6xl font-bold font-mono shimmer-text mb-2">{correctPct}%</div>
        <div className="text-slate-400">
          The AI correctly imagined the future {correctPct}% of the time
        </div>
        <div className="text-slate-600 text-sm mt-1">
          (entries with accuracy ≥ 70% out of {completed.length} total)
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid md:grid-cols-2 gap-6">
        {/* Failure Distribution */}
        <div className="bg-[#1e293b] rounded-xl border border-slate-700/50 p-5">
          <h3 className="text-sm font-medium text-slate-300 mb-4">Failure Distribution</h3>
          <ResponsiveContainer width="100%" height={250}>
            <PieChart>
              <Pie
                data={pieData}
                cx="50%"
                cy="50%"
                innerRadius={50}
                outerRadius={90}
                dataKey="value"
                paddingAngle={2}
                label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
              >
                {pieData.map((entry) => (
                  <Cell key={entry.key} fill={FAILURE_TYPE_COLORS[entry.key] || "#94a3b8"} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: 8, color: "#f1f5f9" }}
              />
            </PieChart>
          </ResponsiveContainer>
        </div>

        {/* Accuracy Over Time */}
        <div className="bg-[#1e293b] rounded-xl border border-slate-700/50 p-5">
          <h3 className="text-sm font-medium text-slate-300 mb-4">Accuracy Over Time</h3>
          <ResponsiveContainer width="100%" height={250}>
            <LineChart data={accuracyData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="time" tick={{ fill: "#94a3b8", fontSize: 11 }} />
              <YAxis domain={[0, 100]} tick={{ fill: "#94a3b8", fontSize: 11 }} />
              <Tooltip
                contentStyle={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: 8, color: "#f1f5f9" }}
              />
              <Line type="monotone" dataKey="accuracy" stroke="#818cf8" strokeWidth={2} dot={{ fill: "#818cf8", r: 3 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Surprise Over Time */}
      <div className="bg-[#1e293b] rounded-xl border border-slate-700/50 p-5">
        <h3 className="text-sm font-medium text-slate-300 mb-4">Surprise Over Time</h3>
        <ResponsiveContainer width="100%" height={200}>
          <AreaChart data={accuracyData}>
            <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
            <XAxis dataKey="time" tick={{ fill: "#94a3b8", fontSize: 11 }} />
            <YAxis domain={[0, 100]} tick={{ fill: "#94a3b8", fontSize: 11 }} />
            <Tooltip
              contentStyle={{ backgroundColor: "#1e293b", border: "1px solid #334155", borderRadius: 8, color: "#f1f5f9" }}
            />
            <Area type="monotone" dataKey="surprise" stroke="#c084fc" fill="#c084fc" fillOpacity={0.15} strokeWidth={2} />
          </AreaChart>
        </ResponsiveContainer>
        {topSurprises.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {topSurprises.map((e) => (
              <span key={e.id} className="text-xs text-slate-500 bg-slate-800 px-2 py-1 rounded">
                Peak at {formatTime(e.timestamp)}: {e.evaluation?.surprise_score || 0} — {e.evaluation?.divergence_description?.slice(0, 50)}...
              </span>
            ))}
          </div>
        )}
      </div>

      {/* AI Blind Spots */}
      {blindSpots.length > 0 && (
        <div className="bg-[#1e293b] rounded-xl border border-slate-700/50 p-5">
          <h3 className="text-sm font-medium text-slate-300 mb-4">AI Blind Spots</h3>
          <div className="space-y-3">
            {blindSpots.map(([type, count]) => (
              <div key={type} className="flex items-center gap-3">
                <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: FAILURE_TYPE_COLORS[type] }} />
                <div className="flex-1">
                  <div className="flex justify-between">
                    <span className="text-sm text-slate-300">{FAILURE_TYPE_LABELS[type] || type}</span>
                    <span className="text-xs text-slate-500 font-mono">
                      {count} ({Math.round((count / completed.length) * 100)}%)
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">{FAILURE_TYPE_ICONS[type]}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Best & Wildest */}
      <div className="grid md:grid-cols-2 gap-6">
        {best && (
          <div className="bg-[#1e293b] rounded-xl border border-green-500/20 p-5">
            <div className="flex items-center gap-2 mb-3">
              <Award size={16} className="text-green-400" />
              <h3 className="text-sm font-medium text-green-400">Best Prediction</h3>
            </div>
            {best.observationFrame && best.observationFrame.startsWith("data:") && (
              <div className="mb-2">
                <img src={best.observationFrame} alt="" className="w-20 h-14 object-cover rounded" />
              </div>
            )}
            <div className="text-2xl font-bold font-mono text-green-400 mb-1">{best.evaluation?.accuracy || 0}%</div>
            <div className="text-xs text-slate-500">at {formatTime(best.timestamp)}</div>
          </div>
        )}
        {wildest && (
          <div className="bg-[#1e293b] rounded-xl border border-red-500/20 p-5">
            <div className="flex items-center gap-2 mb-3">
              <Zap size={16} className="text-red-400" />
              <h3 className="text-sm font-medium text-red-400">Wildest Miss</h3>
            </div>
            {wildest.observationFrame && wildest.observationFrame.startsWith("data:") && (
              <div className="mb-2">
                <img src={wildest.observationFrame} alt="" className="w-20 h-14 object-cover rounded" />
              </div>
            )}
            <div className="text-2xl font-bold font-mono text-red-400 mb-1">{wildest.evaluation?.surprise_score || 0}</div>
            <p className="text-xs text-slate-400 italic">"{wildest.evaluation?.divergence_description || "N/A"}"</p>
          </div>
        )}
      </div>

      {/* Fun stat */}
      {wildest && (
        <div className="text-center py-4 text-slate-500 text-sm">
          The AI was most confused at <span className="text-indigo-400">{formatTime(wildest.timestamp)}</span>
          {wildest.evaluation?.what_actually_happened &&
            ` — ${wildest.evaluation.what_actually_happened.slice(0, 80)}`}
        </div>
      )}
    </div>
  );
}

// ==================== ENTRY DETAIL MODAL ====================

function EntryDetailModal({ entry, entries, onClose, onNavigate, intervalSec = 5 }) {
  const completedEntries = entries.filter((e) => e.status === "complete" && e.evaluation);
  const currentIdx = completedEntries.findIndex((e) => e.id === entry.id);

  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && currentIdx > 0) onNavigate(completedEntries[currentIdx - 1].id);
      if (e.key === "ArrowRight" && currentIdx < completedEntries.length - 1)
        onNavigate(completedEntries[currentIdx + 1].id);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [currentIdx, completedEntries]);

  if (!entry.description && !entry.evaluation && !entry.prediction) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative bg-[#1a2332] rounded-2xl border border-slate-700/50 max-w-[900px] w-full max-h-[90vh] overflow-y-auto shadow-2xl animate-fade-in-up">
        {/* Close */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-10 p-1.5 rounded-full bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 transition-colors"
        >
          <X size={18} />
        </button>

        {/* Navigation Arrows */}
        {currentIdx > 0 && (
          <button
            onClick={() => onNavigate(completedEntries[currentIdx - 1].id)}
            className="absolute left-4 top-1/2 -translate-y-1/2 z-10 p-2 rounded-full bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 transition-colors"
          >
            <ChevronLeft size={20} />
          </button>
        )}
        {currentIdx < completedEntries.length - 1 && (
          <button
            onClick={() => onNavigate(completedEntries[currentIdx + 1].id)}
            className="absolute right-4 top-1/2 -translate-y-1/2 z-10 p-2 rounded-full bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 transition-colors"
          >
            <ChevronRight size={20} />
          </button>
        )}

        <div className="p-6 space-y-5">
          {/* Frame image */}
          {entry.observationFrame && entry.observationFrame.startsWith("data:") ? (
            <div className="rounded-xl overflow-hidden border border-slate-700/30">
              <div className="px-3 py-1.5 bg-[#0f1729] text-[10px] text-slate-500 font-mono">
                T = {formatTime(entry.timestamp)}
              </div>
              <img src={entry.observationFrame} alt="" className="w-full aspect-video object-cover" />
            </div>
          ) : (
            <div className="bg-slate-800/30 rounded-xl p-6 text-center border border-slate-700/30">
              <Video size={28} className="text-slate-600 mx-auto mb-2" />
              <p className="text-xs text-slate-600">Frame image not saved</p>
            </div>
          )}

          {/* AI Description of this frame */}
          {entry.description && (
            <div className="bg-slate-800/30 border border-slate-700/30 rounded-xl p-4">
              <div className="text-xs text-slate-500 font-medium uppercase tracking-wider mb-2">What the AI sees</div>
              <p className="text-slate-300 text-sm leading-relaxed">{entry.description}</p>
              {entry.activity && (
                <div className="mt-2 text-xs text-slate-500">Activity: <span className="text-indigo-400">{entry.activity}</span></div>
              )}
            </div>
          )}

          {/* Evaluation: how did the PREVIOUS prediction compare to this frame? */}
          {entry.evaluation && (
            <div className="space-y-4">
              {entry.evaluation.predicted_text && (
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4">
                    <div className="text-xs text-indigo-400 font-medium uppercase tracking-wider mb-2">What was predicted</div>
                    <p className="text-slate-300 text-sm leading-relaxed">{entry.evaluation.predicted_text}</p>
                  </div>
                  <div className="bg-green-500/5 border border-green-500/20 rounded-xl p-4">
                    <div className="text-xs text-green-400 font-medium uppercase tracking-wider mb-2">What actually happened</div>
                    <p className="text-slate-300 text-sm leading-relaxed">{entry.evaluation.actual_text || entry.description}</p>
                  </div>
                </div>
              )}

              <div className="bg-slate-800/30 rounded-xl p-4 space-y-3 border border-slate-700/30">
                <p className="text-slate-400 text-sm italic">"{entry.evaluation?.divergence_description || ""}"</p>

                <div className="grid grid-cols-2 gap-4">
                  <HorizontalBar value={entry.evaluation?.accuracy || 0} color={scoreColor(entry.evaluation?.accuracy || 0)} label={`Accuracy: ${entry.evaluation?.accuracy || 0}%`} />
                  <HorizontalBar value={entry.evaluation?.surprise_score || 0} color={surpriseColor(entry.evaluation?.surprise_score || 0)} label={`Surprise: ${entry.evaluation?.surprise_score || 0}`} />
                </div>

                {entry.evaluation?.layer_scores && (
                  <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-700/30">
                    <HorizontalBar value={entry.evaluation.layer_scores?.scene || 0} max={35} color="#818cf8" label={`Scene: ${entry.evaluation.layer_scores?.scene || 0}/35`} height={6} />
                    <HorizontalBar value={entry.evaluation.layer_scores?.activity || 0} max={35} color="#a78bfa" label={`Activity: ${entry.evaluation.layer_scores?.activity || 0}/35`} height={6} />
                    <HorizontalBar value={entry.evaluation.layer_scores?.details || 0} max={30} color="#c4b5fd" label={`Details: ${entry.evaluation.layer_scores?.details || 0}/30`} height={6} />
                  </div>
                )}

                <div className="flex flex-wrap gap-2 items-center">
                  <FailureTypeBadge type={entry.evaluation?.failure_type || "other"} />
                  <span className="text-xs text-slate-600 font-mono">T = {formatTime(entry.timestamp)}</span>
                </div>
              </div>
            </div>
          )}

          {/* Prediction FROM this frame about the next */}
          {entry.prediction && (
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4 space-y-3">
              <div className="text-xs text-indigo-400 font-medium uppercase tracking-wider">Predicting next frame (T={formatTime(entry.timestamp + intervalSec)})</div>
              <p className="text-slate-300 text-sm leading-relaxed">{entry.prediction.prediction}</p>
              {entry.prediction.key_changes?.length > 0 && (
                <div>
                  <div className="text-[10px] text-slate-500 mb-1">Key changes predicted:</div>
                  <ul className="space-y-0.5">
                    {entry.prediction.key_changes.map((c, i) => (
                      <li key={i} className="text-xs text-slate-400 flex gap-2"><span className="text-indigo-400">•</span> {c}</li>
                    ))}
                  </ul>
                </div>
              )}
              {entry.prediction.reasoning && (
                <p className="text-slate-500 text-xs italic">Reasoning: {entry.prediction.reasoning}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== DASHBOARD SCREEN ====================

function DashboardScreen({ runs, onNewDream, onOpenRun, onDeleteRun }) {
  return (
    <div className="min-h-screen relative z-10">
      {/* Header */}
      <div className="border-b border-slate-700/50 bg-[#0f1729]/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-3xl mx-auto px-4 py-5 flex items-center justify-between">
          <h1 className="text-2xl font-bold shimmer-text">Dream Journal</h1>
          <button
            onClick={onNewDream}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium flex items-center gap-2 transition-colors shadow-lg shadow-indigo-500/20"
          >
            <Plus size={16} /> New Dream
          </button>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 py-8">
        {runs.length === 0 ? (
          /* Empty state */
          <div className="text-center py-20 space-y-4">
            <div className="flex justify-center">
              <Moon size={48} className="text-slate-600 animate-float" />
            </div>
            <h2 className="text-xl font-semibold text-slate-400">No dreams yet</h2>
            <p className="text-sm text-slate-600 max-w-sm mx-auto">
              Upload a video and watch AI imagine the future — then see where it dreams wrong.
            </p>
            <button
              onClick={onNewDream}
              className="mt-4 px-6 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-medium flex items-center gap-2 mx-auto transition-all shadow-lg shadow-indigo-500/25"
            >
              <Stars size={18} /> Start Your First Dream
            </button>
          </div>
        ) : (
          /* Run list */
          <div className="space-y-3">
            {runs.map((run) => (
              <div
                key={run.id}
                className="bg-[#1e293b] rounded-xl border border-slate-700/50 hover:border-indigo-500/30 transition-all group"
              >
                <button
                  onClick={() => onOpenRun(run)}
                  className="w-full text-left p-4 flex items-center gap-4"
                >
                  {/* Icon */}
                  <div className="w-11 h-11 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center flex-shrink-0">
                    <Video size={20} className="text-indigo-400" />
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="text-sm font-medium text-slate-200 truncate">{run.videoName}</span>
                      <span className="text-[10px] text-slate-600 flex-shrink-0">{relativeTime(run.createdAt)}</span>
                    </div>
                    <p className="text-xs text-slate-500 truncate">{run.description}</p>
                  </div>

                  {/* Accuracy */}
                  <div className="text-right flex-shrink-0 pr-2">
                    <div className="text-lg font-bold font-mono" style={{ color: scoreColor(run.stats.avgAccuracy) }}>
                      {run.stats.avgAccuracy}%
                    </div>
                    <div className="text-[10px] text-slate-600">avg accuracy</div>
                  </div>
                </button>

                {/* Delete — appears on hover */}
                <div className="flex justify-end px-4 pb-3 -mt-1">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm("Delete this dream? This can't be undone.")) onDeleteRun(run.id);
                    }}
                    className="text-[10px] text-slate-700 hover:text-red-400 transition-colors flex items-center gap-1 opacity-0 group-hover:opacity-100"
                  >
                    <Trash2 size={11} /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== JOURNAL SCREEN WRAPPER ====================

function JournalScreen({ entries, selectedEntryId, onSelectEntry, onCloseModal, onBack, isSavedRun, intervalSec = 5 }) {
  const [activeTab, setActiveTab] = useState("timeline");
  const selectedEntry = entries.find((e) => e.id === selectedEntryId);

  const tabs = [
    { id: "timeline", label: "Timeline", icon: Clock },
    { id: "greatest-hits", label: "Greatest Hits", icon: Zap },
    { id: "insights", label: "Insights", icon: BarChart3 },
  ];

  return (
    <div className="min-h-screen relative z-10">
      {/* Header */}
      <div className="border-b border-slate-700/50 bg-[#0f1729]/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              {onBack && (
                <button
                  onClick={onBack}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-300 hover:bg-slate-800 transition-colors"
                  title="Back to Dashboard"
                >
                  <ArrowLeft size={18} />
                </button>
              )}
              <h1 className="text-2xl font-bold shimmer-text">Dream Journal</h1>
            </div>
            <div className="text-xs text-slate-500">
              {entries.filter((e) => e.status === "complete").length} entries
              {isSavedRun && <span className="ml-2 text-indigo-500/60">· Saved run</span>}
            </div>
          </div>
          <div className="flex gap-1">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors ${
                    activeTab === tab.id
                      ? "bg-indigo-600/20 text-indigo-400 border border-indigo-500/30"
                      : "text-slate-400 hover:text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <Icon size={14} /> {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-5xl mx-auto px-4 py-8">
        {activeTab === "timeline" && <TimelineTab entries={entries} onSelect={onSelectEntry} />}
        {activeTab === "greatest-hits" && <GreatestHitsTab entries={entries} onSelect={onSelectEntry} />}
        {activeTab === "insights" && <InsightsTab entries={entries} />}
      </div>

      {/* Modal */}
      {selectedEntry && selectedEntry.status === "complete" && (
        <EntryDetailModal
          entry={selectedEntry}
          entries={entries}
          onClose={onCloseModal}
          onNavigate={onSelectEntry}
          intervalSec={intervalSec}
        />
      )}
    </div>
  );
}

// ==================== MAIN APP ====================

// ==================== ERROR BOUNDARY ====================

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { hasError: false, error: null }; }
  static getDerivedStateFromError(error) { return { hasError: true, error }; }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0f1729] flex items-center justify-center p-8">
          <div className="bg-[#1e293b] rounded-xl border border-red-500/30 p-8 max-w-lg text-center space-y-4">
            <div className="text-red-400 text-lg font-bold">Something went wrong</div>
            <p className="text-slate-400 text-sm">{this.state.error?.message || "An unexpected error occurred."}</p>
            <button onClick={() => { this.setState({ hasError: false, error: null }); window.location.reload(); }}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-sm">
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ==================== MAIN APP ====================

function AppInner() {
  const [apiKey, setApiKey] = useState("");
  const [screen, setScreen] = useState("dashboard"); // dashboard | upload | processing | journal
  const [entries, setEntries] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [currentEntryIndex, setCurrentEntryIndex] = useState(0);
  const [selectedEntryId, setSelectedEntryId] = useState(null);
  const [intervalSec, setIntervalSec] = useState(5);
  const [savedRuns, setSavedRuns] = useState([]);
  const [currentVideoName, setCurrentVideoName] = useState("");
  const [currentVideoDuration, setCurrentVideoDuration] = useState(0);
  const [viewingSavedRun, setViewingSavedRun] = useState(false);

  const pausedRef = useRef(false);
  const abortRef = useRef(false);
  const entriesRef = useRef([]);
  const currentRunIdRef = useRef("");
  const videoNameRef = useRef("");
  const videoDurationRef = useRef(0);
  const intervalRef = useRef(5);

  // Load saved runs on mount + reset history state to dashboard
  useEffect(() => {
    setSavedRuns(loadAllRuns());
    // Always start on dashboard — clear any stale history state from previous sessions
    window.history.replaceState({ screen: "dashboard" }, "", window.location.pathname);
  }, []);

  // Keep entriesRef in sync
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // Browser back button support
  useEffect(() => {
    const handlePopState = (e) => {
      const state = e.state;
      if (state && state.screen) {
        // Don't allow going back during processing
        if (isProcessing) {
          window.history.pushState({ screen: "processing" }, "", "");
          return;
        }
        setScreen(state.screen);
        if (state.screen === "dashboard") {
          setViewingSavedRun(false);
          setSelectedEntryId(null);
        }
      } else {
        setScreen("dashboard");
        setViewingSavedRun(false);
        setSelectedEntryId(null);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isProcessing]);

  const navigateTo = (newScreen) => {
    window.history.pushState({ screen: newScreen }, "", "");
    setScreen(newScreen);
  };

  const handleStart = async ({ videoFile, interval, videoDuration }) => {
    setIntervalSec(interval);
    setCurrentVideoName(videoFile.name);
    setCurrentVideoDuration(videoDuration);
    // Store in refs for auto-save closure (async handleStart can't see state updates)
    videoNameRef.current = videoFile.name;
    videoDurationRef.current = videoDuration;
    intervalRef.current = interval;
    setViewingSavedRun(false);
    navigateTo("processing");
    setIsProcessing(true);
    setIsPaused(false);
    pausedRef.current = false;
    abortRef.current = false;
    currentRunIdRef.current = "run_" + Date.now();

    // Master try-catch: NEVER let handleStart crash silently
    try {

    // Extract frames at prediction interval only
    let result;
    try {
      result = await extractFrames(videoFile, interval, videoDuration);
    } catch (err) {
      alert("Error extracting frames: " + err.message);
      navigateTo("upload");
      setIsProcessing(false);
      return;
    }

    const { frames } = result;
    if (frames.length === 0) {
      alert("No frames could be extracted from this video.");
      navigateTo("upload");
      setIsProcessing(false);
      return;
    }

    // Build entries — one per extracted frame
    const initialEntries = frames.map((f, i) => ({
      id: i,
      timestamp: f.timestamp,
      observationFrame: f.base64,
      description: null,       // AI's description of this frame
      objects: [],
      activity: null,
      prediction: null,        // prediction made FROM this frame about the next
      evaluation: null,        // evaluation of previous frame's prediction vs this frame's reality
      status: "pending",
      error: null,
    }));

    console.log(`[Dream Journal] Video: ${videoDuration.toFixed(1)}s, Interval: ${interval}s, Frames: ${frames.length}, Entries: ${initialEntries.length}`);

    setEntries(initialEntries);

    // Rolling context: accumulated descriptions for prediction
    const allDescriptions = [];

    // Process entries sequentially: describe → evaluate → predict
    for (let i = 0; i < initialEntries.length; i++) {
      if (abortRef.current) break;
      while (pausedRef.current) { await sleep(200); if (abortRef.current) break; }
      if (abortRef.current) break;

      setCurrentEntryIndex(i);
      const entryId = initialEntries[i].id;
      const entryTs = initialEntries[i].timestamp;

      try {
        // ===== Step A: DESCRIBE this frame =====
        setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "describing" } : e));

        let frameDescription = null;
        try {
          frameDescription = await retryWithBackoff(() =>
            describeFrame(apiKey, initialEntries[i].observationFrame, entryTs)
          );
        } catch (err) {
          console.warn(`[Dream Journal] Description failed for T=${entryTs}s: ${err.message}`);
          setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "failed", error: err.message } : e));
          await sleep(1000);
          continue;
        }

        const descText = (frameDescription && typeof frameDescription === "object"
          ? frameDescription.description || JSON.stringify(frameDescription)
          : String(frameDescription || "Frame analyzed"));

        allDescriptions.push({ timestamp: entryTs, description: descText });

        setEntries((prev) => prev.map((e) => e.id === entryId ? {
          ...e,
          description: descText,
          objects: (frameDescription && Array.isArray(frameDescription.objects)) ? frameDescription.objects : [],
          activity: (frameDescription && frameDescription.activity) || "",
        } : e));

        await sleep(800);

        // ===== Step B: EVALUATE previous prediction against this frame's description =====
        if (i > 0 && !abortRef.current) {
          const prevEntry = entriesRef.current.find((e) => e.id === initialEntries[i - 1].id);
          const prevPredictionText = prevEntry?.prediction?.prediction;
          if (prevPredictionText) {
            setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "evaluating" } : e));

            let evaluation = null;
            try {
              evaluation = await retryWithBackoff(() =>
                comparePredictionToReality(apiKey, prevPredictionText, descText, interval)
              );
            } catch (err) {
              console.warn(`[Dream Journal] Evaluation failed for T=${entryTs}s: ${err.message}`);
            }

            if (evaluation && typeof evaluation === "object") {
              evaluation.predicted_text = prevPredictionText;
              evaluation.actual_text = descText;
              setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, evaluation } : e));
            }

            await sleep(800);
          }
        }

        // ===== Step C: PREDICT next frame (skip if last frame) =====
        if (i < initialEntries.length - 1 && !abortRef.current) {
          while (pausedRef.current) { await sleep(200); if (abortRef.current) break; }
          if (!abortRef.current) {
            setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "predicting" } : e));

            let prediction = null;
            try {
              prediction = await retryWithBackoff(() =>
                predictNextFrame(apiKey, initialEntries[i].observationFrame, allDescriptions, entryTs, interval)
              );
            } catch (err) {
              console.warn(`[Dream Journal] Prediction failed for T=${entryTs}s: ${err.message}`);
            }

            if (prediction && typeof prediction === "object") {
              setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, prediction } : e));
            }

            await sleep(800);
          }
        }

        // Mark as complete
        setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "complete" } : e));

      } catch (loopErr) {
        // Catch ANY unexpected error for this entry — never let the loop crash
        console.error(`[Dream Journal] Unexpected error processing frame ${i} (T=${entryTs}s):`, loopErr);
        setEntries((prev) => prev.map((e) => e.id === entryId ? { ...e, status: "failed", error: loopErr.message || "Unexpected error" } : e));
      }

      await sleep(300);
    }

    } catch (fatalErr) {
      console.error("[Dream Journal] Fatal error in processing pipeline:", fatalErr);
    }

    setIsProcessing(false);

    // Auto-save the run using entriesRef for latest state
    try {
      setTimeout(() => {
        const latestEntries = entriesRef.current;
        if (latestEntries.length > 0) {
          const run = buildRunSummary(latestEntries, videoNameRef.current, videoDurationRef.current, intervalRef.current, currentRunIdRef.current);
          console.log(`[Dream Journal] Saving run: ${run.stats.completedEntries} completed of ${run.stats.totalEntries} total`);
          saveRun(run);
          setSavedRuns(loadAllRuns());
        }
      }, 200);
    } catch (saveErr) {
      console.error("[Dream Journal] Error saving run:", saveErr);
    }

    if (!abortRef.current) {
      navigateTo("journal");
    }
  };

  const handlePause = () => {
    setIsPaused(true);
    pausedRef.current = true;
  };

  const handleResume = () => {
    setIsPaused(false);
    pausedRef.current = false;
  };

  const handleSkip = () => {
    abortRef.current = true;
    setIsProcessing(false);

    // Auto-save on skip
    setTimeout(() => {
      const latestEntries = entriesRef.current;
      const run = buildRunSummary(latestEntries, videoNameRef.current, videoDurationRef.current, intervalRef.current, currentRunIdRef.current);
      saveRun(run);
      setSavedRuns(loadAllRuns());
    }, 200);

    navigateTo("journal");
  };

  const handleOpenRun = (run) => {
    // Load saved run entries into state (no images)
    setEntries(run.entries);
    setIntervalSec(run.interval);
    setViewingSavedRun(true);
    navigateTo("journal");
  };

  const handleDeleteRun = (runId) => {
    deleteRun(runId);
    setSavedRuns(loadAllRuns());
  };

  const handleBackToDashboard = () => {
    setSelectedEntryId(null);
    setViewingSavedRun(false);
    navigateTo("dashboard");
  };

  return (
    <div className="min-h-screen bg-[#0f1729]">
      <StarField />
      {screen === "dashboard" && (
        <DashboardScreen
          runs={savedRuns}
          onNewDream={() => navigateTo("upload")}
          onOpenRun={handleOpenRun}
          onDeleteRun={handleDeleteRun}
        />
      )}
      {screen === "upload" && (
        <LandingScreen apiKey={apiKey} setApiKey={setApiKey} onStart={handleStart} />
      )}
      {screen === "processing" && (
        <ProcessingScreen
          entries={entries}
          currentIndex={currentEntryIndex}
          isProcessing={isProcessing}
          isPaused={isPaused}
          onPause={handlePause}
          onResume={handleResume}
          onSkip={handleSkip}
        />
      )}
      {screen === "journal" && (
        <JournalScreen
          entries={entries}
          selectedEntryId={selectedEntryId}
          onSelectEntry={setSelectedEntryId}
          onCloseModal={() => setSelectedEntryId(null)}
          onBack={handleBackToDashboard}
          isSavedRun={viewingSavedRun}
          intervalSec={intervalSec}
        />
      )}
    </div>
  );
}

// Wrap in error boundary so crashes show a recovery UI instead of blank screen
export default function App() {
  return <ErrorBoundary><AppInner /></ErrorBoundary>;
}
