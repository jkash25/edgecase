"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
type Prompt = { id: string; text: string; category: string };
type Tier = "Happy Path" | "Boilerplate" | "Corner Case" | "Heisenbug" | "Undefined Behavior";
type TierInfo = { tier: Tier; points: number };
type AnswerResult = {
  matched: boolean;
  canonical: string | null;
  tier: Tier | null;
  points: number;
  note: string;
  timed_out?: boolean;
};
type LoggedAnswer = { tier: Tier | null; points: number; timedOut: boolean };
type Phase = "loading" | "ready" | "reading" | "answering" | "diving" | "revealed" | "complete" | "error";
type Zone = { name: string; score: number; index: string; ring: string; color: string };

const promptDuration = 20;
const anonymousIdKey = "edgecase:anonymous-id:v1";
const testModeKey = "edgecase:test-mode:v1";
const testAnonymousIdKey = "edgecase:anonymous-id:test:v1";
let volatileAnonymousId: string | null = null;
let canvasCodeFont = "Consolas, monospace";

function getAnonymousId() {
  try {
    const testMode = process.env.NODE_ENV !== "production" && window.localStorage.getItem(testModeKey) === "1";
    const storageKey = testMode ? testAnonymousIdKey : anonymousIdKey;
    const savedId = window.localStorage.getItem(storageKey);
    if (savedId) return savedId;
    const id = window.crypto.randomUUID();
    window.localStorage.setItem(storageKey, id);
    return id;
  } catch {
    volatileAnonymousId ??= window.crypto.randomUUID();
    return volatileAnonymousId;
  }
}

const zones: Zone[] = [
  { name: "Application", score: 0, index: "01", ring: "RING 3", color: "#38bdf8" },
  { name: "Framework", score: 60, index: "02", ring: "USERLAND", color: "#2dd4bf" },
  { name: "Runtime", score: 160, index: "03", ring: "MANAGED VM", color: "#818cf8" },
  { name: "Kernel", score: 260, index: "04", ring: "RING 0", color: "#4ade80" },
  { name: "Firmware", score: 360, index: "05", ring: "RING -2", color: "#fbbf24" },
  { name: "Microarchitecture", score: 460, index: "06", ring: "PIPELINE", color: "#fb7185" },
  { name: "Logic Gates", score: 560, index: "07", ring: "RTL / HDL", color: "#c084fc" },
  { name: "Silicon", score: 640, index: "08", ring: "NANOSCALE", color: "#fde047" },
];

const tierOrder: Tier[] = ["Happy Path", "Boilerplate", "Corner Case", "Heisenbug", "Undefined Behavior"];
const tierClass: Record<Tier, string> = {
  "Happy Path": "happyPath",
  Boilerplate: "boilerplate",
  "Corner Case": "cornerCase",
  Heisenbug: "heisenbug",
  "Undefined Behavior": "undefinedBehavior",
};

function getZone(score: number) {
  return zones.filter((zone) => score >= zone.score).at(-1) ?? zones[0];
}

function pixelText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, size = 8) {
  ctx.fillStyle = color;
  ctx.font = `600 ${size}px ${canvasCodeFont}`;
  ctx.textBaseline = "middle";
  ctx.fillText(text, Math.floor(x), Math.floor(y));
}

function drawPixelDuck(ctx: CanvasRenderingContext2D, x: number, y: number, tick: number, diving: boolean, zoneIndex: number) {
  const bob = diving ? 0 : Math.round(Math.sin(tick * 0.08) * 2);
  const left = Math.floor(x - 10);
  const top = Math.floor(y - 9 + bob);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1.6, 1.6);
  ctx.translate(-x, -y);
  if (diving) {
    ctx.fillStyle = "rgba(255,255,255,.72)";
    for (let i = 0; i < 4; i += 1) ctx.fillRect(left - 7 + i * 10, top - 17 + ((tick * 4 + i * 5) % 18), 1, 8);
    ctx.translate(x, y);
    ctx.rotate(0.28);
    ctx.translate(-x, -y);
  }
  if (zoneIndex >= 5) {
    ctx.fillStyle = zoneIndex === 7 ? "rgba(253,224,71,.24)" : "rgba(34,211,238,.22)";
    ctx.fillRect(left - 3, top - 3, 25, 21);
  }
  ctx.fillStyle = "#facc15";
  ctx.fillRect(left + 9, top + 1, 6, 5);
  ctx.fillRect(left + 8, top + 2, 1, 4);
  ctx.fillStyle = "#fef08a";
  ctx.fillRect(left + 10, top, 3, 1);
  ctx.fillStyle = zoneIndex === 3 ? "#4ade80" : zoneIndex === 4 ? "#fbbf24" : "#0f172a";
  ctx.fillRect(left + 13, top + 2, 1, 1);
  ctx.fillStyle = "#f97316";
  ctx.fillRect(left + 15, top + 3, 4, 2);
  ctx.fillStyle = "#facc15";
  ctx.fillRect(left + 3, top + 6, 12, 6);
  ctx.fillRect(left + 1, top + 5, 2, 4);
  ctx.fillRect(left + 2, top + 7, 1, 4);
  ctx.fillStyle = "#ca8a04";
  ctx.fillRect(left + 4, top + 12, 10, 1);
  ctx.fillStyle = "#eab308";
  ctx.fillRect(left + 6, top + 7 + (diving && Math.floor(tick / 5) % 2 ? 1 : 0), 5, 3);
  if (zoneIndex >= 5) {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(left + 11, top + 8, 3, 3);
    ctx.fillStyle = zoneIndex === 7 ? "#fde047" : "#38bdf8";
    ctx.fillRect(left + 12, top + 9, 1, 1);
  }
  ctx.restore();
}

function drawStackWorld(ctx: CanvasRenderingContext2D, width: number, height: number, score: number, tick: number, diving: boolean) {
  const palettes = [
    ["#0d1528", "#19233a"], ["#0d1d2b", "#14343c"], ["#11152c", "#24244a"], ["#0b211d", "#13382d"],
    ["#24190d", "#3e2912"], ["#291321", "#41132d"], ["#18162c", "#29204c"], ["#211e12", "#393116"],
  ];
  const zone = getZone(score);
  const zoneIndex = Number(zone.index) - 1;
  const nextColors = palettes[zoneIndex];
  const background = ctx.createLinearGradient(0, 0, 0, height);
  background.addColorStop(0, nextColors[0]);
  background.addColorStop(1, nextColors[1]);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const worldHeight = 1540;
  const worldY = (value: number) => (value / 700) * worldHeight;
  const depthProgress = Math.sqrt(Math.min(700, Math.max(0, score)) / 700);
  const duckY = height * (0.3 + depthProgress * 0.56);
  const cameraTop = worldY(score) - duckY;
  ctx.save();
  ctx.translate(0, -cameraTop);
  const left = 18;
  const right = width - 18;
  const center = width / 2;

  // Application: floating UI cards and a pixel cursor.
  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(center - 150, 35, 100, 66);
  ctx.fillStyle = "#0284c7";
  ctx.fillRect(center - 150, 35, 100, 10);
  ctx.fillStyle = "#334155";
  ctx.fillRect(center - 141, 57, 75, 5);
  ctx.fillRect(center - 141, 69, 55, 4);
  ctx.fillStyle = "#3b82f6";
  ctx.fillRect(center - 141, 82, 38, 9);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(center + 49, 48, 82, 54);
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(center + 57, 56, 22, 22);
  ctx.fillStyle = "#94a3b8";
  ctx.fillRect(center + 84, 57, 39, 4);
  ctx.fillRect(center + 84, 67, 33, 4);
  ctx.fillStyle = "#10b981";
  ctx.fillRect(center + 84, 78, 32, 8);

  // Framework: import statements and dependency branches.
  for (let i = 0; i < 6; i += 1) {
    const x = width * (0.1 + (i % 3) * 0.36);
    const y = 145 + i * 24;
    ctx.strokeStyle = "rgba(45,212,191,.42)";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 38, y + 16);
    ctx.stroke();
    ctx.fillStyle = "#2dd4bf";
    ctx.fillRect(x - 2, y - 2, 5, 5);
    pixelText(ctx, ["import { render }", "package.json", "use std::sync", "#include <mem>", "runtime/eventloop"][i % 5], x + 44, y + 13, "#5eead4", 7);
  }

  // Runtime: call stack, heap blocks, and a small sweeping collector.
  ["main()", "dispatch()", "parseAST()", "gcAlloc()"].forEach((label, i) => {
    const y = 470 - i * 20;
    ctx.fillStyle = i === 3 ? "#6366f1" : "#312e81";
    ctx.fillRect(left + 12, y, 67, 16);
    ctx.strokeStyle = "#818cf8";
    ctx.strokeRect(left + 12, y, 67, 16);
    pixelText(ctx, label, left + 17, y + 8, "#e0e7ff", 7);
  });
  for (let i = 0; i < 8; i += 1) {
    const x = width * 0.48 + i * 18;
    ctx.fillStyle = i % 2 ? "#f43f5e" : "#4f46e5";
    ctx.fillRect(x, 455, 13, 13);
    ctx.fillStyle = "#c7d2fe";
    ctx.fillRect(x + 2, 457, 4, 4);
  }
  const collectorX = width * 0.5 + ((tick * 0.55) % Math.max(40, width * 0.4));
  ctx.fillStyle = "#fbbf24";
  ctx.fillRect(collectorX, 451, 15, 15);
  pixelText(ctx, "GC", collectorX + 2, 447, "#fde047", 7);

  // Kernel: syscall text and a process table.
  ["sys_read(fd=0, buf, 4096)", "sys_fork() -> pid 1337", "sys_mmap(PROT_EXEC)", "sys_futex(FUTEX_WAKE)", "ksoftirqd/0: scheduling"].forEach((line, i) => {
    pixelText(ctx, `> ${line}`, left, 565 + i * 28, "#4ade80", 8);
  });
  ctx.fillStyle = "rgba(2,44,34,.86)";
  ctx.fillRect(width * 0.68, 580, Math.min(width * 0.28, 145), 82);
  ctx.strokeStyle = "#22c55e";
  ctx.strokeRect(width * 0.68, 580, Math.min(width * 0.28, 145), 82);
  ["PID STATE CMD", "1    S    init", "42   R    kworker", "99   S    netd"].forEach((line, i) => pixelText(ctx, line, width * 0.68 + 7, 593 + i * 17, "#86efac", 7));

  // Firmware: POST banner, hex rows, and a ROM chip.
  ctx.fillStyle = "rgba(245,158,11,.18)";
  ctx.fillRect(left, 755, width - left * 2, 16);
  pixelText(ctx, "BIOS ROM // POST OK // 0x7C00 BOOT", left + 6, 763, "#fbbf24", 8);
  ["0x7C00: FA 31 C0 8E D8 8E C0", "0x7C10: BC 00 7C FB B4 0E B0", "0x7C20: 45 CD 10 EB FE 55 AA", "0xFFFF: EA 5B E0 00 F0 30 36"].forEach((line, i) => pixelText(ctx, line, left + 6, 795 + i * 25, "#f59e0b", 8));
  ctx.fillStyle = "#1c1917";
  ctx.fillRect(width * 0.75, 815, 52, 40);
  ctx.strokeStyle = "#fbbf24";
  ctx.strokeRect(width * 0.75, 815, 52, 40);
  pixelText(ctx, "EEPROM", width * 0.75 + 5, 835, "#fcd34d", 7);

  // Microarchitecture: a lit five stage pipeline with cache/register blocks.
  const stages = ["IF", "ID", "EX", "MEM", "WB"];
  const startX = center - 112;
  stages.forEach((label, i) => {
    const x = startX + i * 43;
    ctx.fillStyle = Math.floor(tick / 14) % 5 === i ? "#fb7185" : "rgba(76,5,25,.88)";
    ctx.fillRect(x, 960, 34, 23);
    ctx.strokeStyle = "#f43f5e";
    ctx.strokeRect(x, 960, 34, 23);
    pixelText(ctx, label, x + 7, 972, "#ffe4e6", 8);
  });
  ctx.fillStyle = "rgba(136,19,55,.8)";
  ctx.fillRect(startX, 1050, 82, 24);
  ctx.fillRect(startX + 94, 1050, 102, 24);
  ctx.strokeStyle = "#fb7185";
  ctx.strokeRect(startX, 1050, 82, 24);
  ctx.strokeRect(startX + 94, 1050, 102, 24);
  pixelText(ctx, "L1 CACHE 64KB", startX + 5, 1062, "#ffe4e6", 7);
  pixelText(ctx, "RAX / RIP REGS", startX + 99, 1062, "#ffe4e6", 7);

  // Logic gates and bright signal traces.
  [[width * 0.12, 1190, "AND"], [width * 0.72, 1244, "XOR"]].forEach(([xVal, yVal, label]) => {
    const x = Number(xVal);
    const y = Number(yVal);
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 22, y + 5);
    ctx.lineTo(x, y + 5);
    ctx.moveTo(x - 22, y + 18);
    ctx.lineTo(x, y + 18);
    ctx.moveTo(x + 28, y + 12);
    ctx.lineTo(x + 72, y + 12);
    ctx.stroke();
    ctx.fillStyle = "#164e63";
    ctx.fillRect(x, y, 28, 24);
    ctx.strokeRect(x, y, 28, 24);
    pixelText(ctx, String(label), x + 4, y + 12, "#cffafe", 7);
    ctx.fillStyle = "#fde047";
    ctx.fillRect(x + 28 + ((tick * 1.4) % 46), y + 10, 4, 4);
  });

  // Silicon wafer: transistor grid and drifting electrons.
  for (let x = left; x < right; x += 27) {
    for (let y = 1300; y < 1510; y += 27) {
      const pulse = Math.sin(tick * 0.06 + (x + y) * 0.05);
      ctx.strokeStyle = pulse > 0.35 ? "rgba(253,224,71,.48)" : "rgba(34,211,238,.24)";
      ctx.strokeRect(x, y, 22, 22);
      ctx.fillStyle = pulse > 0.5 ? "#38bdf8" : "#d97706";
      ctx.fillRect(x + 5, y + 10, 12, 2);
      ctx.fillStyle = "#fde047";
      ctx.fillRect(x + 10, y + 5, 2, 12);
    }
  }
  for (let i = 0; i < 12; i += 1) {
    ctx.fillStyle = i % 2 ? "#22d3ee" : "#fde047";
    ctx.fillRect((i * 43 + tick * 2) % width, 1320 + (i * 19) % 180, 3, 3);
  }

  // Layer boundaries and labels.
  zones.slice(1).forEach((item) => {
    const y = worldY(item.score);
    ctx.fillStyle = item.color;
    for (let x = 0; x < width; x += 9) ctx.fillRect(x, y, 4, 1);
    ctx.fillStyle = "rgba(9,13,26,.9)";
    ctx.fillRect(width - 190, y - 7, 182, 13);
    ctx.strokeStyle = item.color;
    ctx.strokeRect(width - 190, y - 7, 182, 13);
    pixelText(ctx, `▼ ${item.score} PTS // ${item.name.toUpperCase()}`, width - 185, y, item.color, 7);
  });
  ctx.restore();

  // Screen-space ruler and mascot remain visible while the world scrolls.
  const visibleStart = Math.max(0, Math.floor((cameraTop / (worldHeight / 700)) / 20) * 20);
  const visibleEnd = Math.min(700, Math.ceil(((cameraTop + height) / (worldHeight / 700)) / 20) * 20);
  for (let point = visibleStart; point <= visibleEnd; point += 20) {
    const y = worldY(point) - cameraTop;
    const major = point % 100 === 0;
    ctx.fillStyle = major ? "rgba(253,224,71,.75)" : "rgba(148,163,184,.4)";
    ctx.fillRect(2, y, major ? 7 : 4, 1);
    if (major && point <= 700) pixelText(ctx, String(point), 11, y + 3, "rgba(253,224,71,.8)", 7);
  }
  drawPixelDuck(ctx, width / 2, duckY, tick, diving, zoneIndex);
}

const StackCanvas = memo(function StackCanvas({ score, diving, onDescentComplete }: { score: number; diving: boolean; onDescentComplete: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scoreRef = useRef(score);
  const divingRef = useRef(diving);
  const currentScoreRef = useRef(score);
  const animationRef = useRef({ from: score, to: score, started: 0, duration: 0, active: false });
  const finishRef = useRef(onDescentComplete);
  const scheduleRenderRef = useRef<() => void>(() => undefined);

  useEffect(() => { finishRef.current = onDescentComplete; }, [onDescentComplete]);
  useEffect(() => { scoreRef.current = score; }, [score]);
  useEffect(() => { divingRef.current = diving; }, [diving]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let frame = 0;
    let scheduled = false;
    let tick = 0;
    let lastDraw = 0;
    let width = 0;
    let height = 0;
    canvasCodeFont = getComputedStyle(document.documentElement).getPropertyValue("--font-code").trim() || "Consolas, monospace";

    const resize = () => {
      // This canvas is decorative background art; rendering it at 1.25x keeps
      // high-DPI displays from spending most of the frame budget on pixels.
      const ratio = Math.min(window.devicePixelRatio || 1, 1.25);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const draw = (now: number) => {
      scheduled = false;
      if (divingRef.current && now - lastDraw < 1000 / 24) {
        scheduleRenderRef.current();
        return;
      }
      lastDraw = now;
      tick += 1;
      const motion = animationRef.current;
      if (motion.active) {
        const progress = Math.min(1, (now - motion.started) / motion.duration);
        const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
        currentScoreRef.current = motion.from + (motion.to - motion.from) * eased;
        if (progress >= 1) {
          currentScoreRef.current = motion.to;
          motion.active = false;
          finishRef.current();
        }
      }
      drawStackWorld(ctx, width, height, currentScoreRef.current, tick, divingRef.current);
      if (divingRef.current) scheduleRenderRef.current();
    };

    scheduleRenderRef.current = () => {
      if (scheduled) return;
      scheduled = true;
      frame = window.requestAnimationFrame(draw);
    };

    resize();
    scheduleRenderRef.current();
    window.addEventListener("resize", resize);
    const observer = new ResizeObserver(resize);
    observer.observe(document.documentElement);
    return () => {
      window.cancelAnimationFrame(frame);
      scheduleRenderRef.current = () => undefined;
      window.removeEventListener("resize", resize);
      observer.disconnect();
    };
    // The animation is intentionally managed by the reactive update effect below.
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const target = score;
    if (diving) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      animationRef.current = {
        from: currentScoreRef.current,
        to: target,
        started: performance.now(),
        duration: reduced ? 260 : 3000,
        active: true,
      };
    } else {
      currentScoreRef.current = target;
      animationRef.current = { from: target, to: target, started: 0, duration: 0, active: false };
    }
    scheduleRenderRef.current();
  }, [score, diving]);

  return <canvas ref={canvasRef} className="stackCanvas" aria-hidden="true" />;
});

function PixelDuckIcon({ small = false }: { small?: boolean }) {
  return (
    <svg className={small ? "duckSmall" : "duckLarge"} viewBox="0 0 16 16" aria-hidden="true" shapeRendering="crispEdges">
      <rect x="7" y="2" width="5" height="4" fill="#facc15" />
      <rect x="6" y="3" width="1" height="3" fill="#facc15" />
      <rect x="10" y="3" width="1" height="1" fill="#0f172a" />
      <rect x="12" y="4" width="3" height="2" fill="#f97316" />
      <rect x="3" y="6" width="9" height="5" fill="#facc15" />
      <rect x="2" y="7" width="1" height="3" fill="#eab308" />
      <rect x="5" y="7" width="4" height="3" fill="#eab308" />
      <rect x="6" y="8" width="2" height="1" fill="#fef08a" />
      <rect x="4" y="11" width="7" height="1" fill="#ca8a04" />
    </svg>
  );
}

function GameTimer({
  phase,
  deadline,
  isSubmitting,
  onReadingComplete,
  onTimeout,
}: {
  phase: "reading" | "answering";
  deadline: number | null;
  isSubmitting: boolean;
  onReadingComplete: () => void;
  onTimeout: () => void;
}) {
  const [seconds, setSeconds] = useState(3);

  useEffect(() => {
    if (phase === "reading" && isSubmitting) return;
    const endAt = phase === "reading" ? Date.now() + 3000 : deadline;
    if (endAt === null) return;
    let timer = 0;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      setSeconds(remaining);
      if (remaining === 0) {
        if (phase === "reading") onReadingComplete();
        else if (!isSubmitting) timer = window.setTimeout(onTimeout, 120);
        return;
      }
      const nextSecond = endAt - (remaining - 1) * 1000;
      timer = window.setTimeout(tick, Math.max(16, nextSecond - Date.now()));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [deadline, isSubmitting, onReadingComplete, onTimeout, phase]);

  const isReading = phase === "reading";
  return (
    <div className="timer">
      <div className="timerMeta"><span>{isReading ? "READING BUFFER" : "TIME LEFT"}</span><strong>{isReading ? `0${seconds}.0s` : `00:${String(seconds).padStart(2, "0")}`}</strong></div>
      <div className="timerTrack"><span data-urgent={!isReading && phase === "answering" && seconds <= 5} style={{ width: `${isReading ? seconds / 3 * 100 : seconds / promptDuration * 100}%` }} /></div>
    </div>
  );
}

function AnswerForm({
  errorMessage,
  isSubmitting,
  onSubmit,
  onSkip,
}: {
  errorMessage: string;
  isSubmitting: boolean;
  onSubmit: (answer: string) => void;
  onSkip: () => void;
}) {
  const [answer, setAnswer] = useState("");
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus({ preventScroll: true }); }, []);

  return (
    <>
      <p className="errorLine" role="alert" aria-live="polite">{errorMessage && errorMessage !== dismissedError ? errorMessage : "\u00a0"}</p>
      <form className="answerForm" onSubmit={(event) => { event.preventDefault(); setDismissedError(null); onSubmit(answer); }}>
        <label className="srOnly" htmlFor="answerInput">Your computer science answer</label>
        <input ref={inputRef} id="answerInput" autoComplete="off" disabled={isSubmitting} maxLength={120} onChange={(event) => { setAnswer(event.target.value); if (errorMessage) setDismissedError(errorMessage); }} placeholder="Type your CS answer…" value={answer} />
        <button type="submit" className="submitButton" disabled={!answer.trim() || isSubmitting}>{isSubmitting ? "CHECKING…" : "EXECUTE ↵"}</button>
      </form>
      <div className="formFoot"><span>Unrecognized guesses don&apos;t end your turn.</span><button type="button" disabled={isSubmitting} onClick={onSkip}>SKIP PROMPT →</button></div>
    </>
  );
}

export default function Home() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [tiers, setTiers] = useState<TierInfo[]>(tierOrder.map((tier, index) => ({ tier, points: [10, 30, 60, 85, 100][index] })));
  const [phase, setPhase] = useState<Phase>("loading");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [answerDeadline, setAnswerDeadline] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [loggedAnswers, setLoggedAnswers] = useState<LoggedAnswer[]>([]);
  const [hasProgress, setHasProgress] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDiving, setIsDiving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [shareMessage, setShareMessage] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);
  const [previewZoneIndex, setPreviewZoneIndex] = useState<number | null>(null);

  const currentPrompt = prompts[questionIndex];
  const currentZone = useMemo(() => getZone(score), [score]);
  const visualZone = previewZoneIndex === null ? currentZone : zones[previewZoneIndex];
  const visualScore = previewZoneIndex === null ? score : visualZone.score;

  const revealTimeout = useCallback((note = "Time's up. The next prompt is ready when you are.") => {
    setAnswerDeadline(null);
    const timeoutResult: AnswerResult = { matched: false, canonical: null, tier: null, points: 0, note, timed_out: true };
    setResult(timeoutResult);
    setLoggedAnswers((answers) => [...answers, { tier: null, points: 0, timedOut: true }]);
    setPhase("revealed");
  }, []);

  const startServerPrompt = useCallback(async (prompt: Prompt) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const response = await fetch("/api/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: prompt.id, anonId: getAnonymousId() }),
      });
      const data = (await response.json()) as { secondsLeft?: number; timedOut?: boolean; error?: string };
      if (!response.ok) throw new Error(data.error ?? "The prompt could not be started.");
      if (data.timedOut) {
        setAnswerDeadline(null);
        revealTimeout();
      } else {
        const remaining = data.secondsLeft ?? promptDuration;
        setAnswerDeadline(Date.now() + remaining * 1000);
        setPhase("answering");
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "The prompt could not be started.");
      setPhase("error");
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, revealTimeout]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadPrompts() {
      try {
        const anonId = getAnonymousId();
        const response = await fetch(`/api/daily?anonId=${encodeURIComponent(anonId)}`, { signal: controller.signal });
        if (!response.ok) throw new Error("The daily dive could not be loaded.");
        const data = (await response.json()) as {
          prompts?: Prompt[];
          tiers?: TierInfo[];
          progress?: { promptId: string; tier: string | null; points: number; timedOut: boolean }[];
        };
        if (!Array.isArray(data.prompts) || data.prompts.length !== 7) throw new Error("Today's prompt set is unavailable. Try again shortly.");
        setPrompts(data.prompts);
        if (Array.isArray(data.tiers) && data.tiers.length === 5) setTiers(data.tiers);
        const completed = Array.isArray(data.progress) ? data.progress : [];
        setLoggedAnswers(completed.map(({ tier, points, timedOut }) => ({ tier: tier as Tier | null, points, timedOut })));
        setScore(completed.reduce((total, item) => total + item.points, 0));
        setQuestionIndex(Math.min(completed.length, data.prompts.length - 1));
        setHasProgress(completed.length > 0);
        setPhase(completed.length >= 7 ? "complete" : "ready");
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setErrorMessage(error instanceof Error ? error.message : "Something went wrong loading the game.");
        setPhase("error");
      }
    }
    void loadPrompts();
    return () => controller.abort();
  }, []);

  const onReadingComplete = useCallback(() => {
    if (currentPrompt) void startServerPrompt(currentPrompt);
  }, [currentPrompt, startServerPrompt]);

  const onAnswerTimeout = useCallback(() => {
    void fetch("/api/timeout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ promptId: currentPrompt?.id, anonId: getAnonymousId() }),
    }).catch(() => undefined);
    revealTimeout();
  }, [currentPrompt?.id, revealTimeout]);

  useEffect(() => {
    if (!rulesOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setRulesOpen(false); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rulesOpen]);

  const finishDescent = useCallback(() => {
    setIsDiving(false);
    setPhase((current) => current === "diving" ? "revealed" : current);
  }, []);

  async function submitAnswer(answer: string) {
    const trimmedAnswer = answer.trim();
    if (!currentPrompt || !trimmedAnswer || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const response = await fetch("/api/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: currentPrompt.id, input: trimmedAnswer, anonId: getAnonymousId() }),
      });
      const data = (await response.json()) as AnswerResult & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Your answer could not be checked. Please try again.");
      if (data.timed_out) {
        revealTimeout(data.note);
        return;
      }
      if (!data.matched) {
        setErrorMessage("We don't recognize that answer yet. Try another before time runs out.");
        return;
      }
      setResult(data);
      setAnswerDeadline(null);
      setScore((total) => total + data.points);
      setLoggedAnswers((answers) => [...answers, { tier: data.tier, points: data.points, timedOut: false }]);
      setPreviewZoneIndex(null);
      if (data.points > 0) {
        setIsDiving(true);
        setPhase("diving");
      } else setPhase("revealed");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Your answer could not be checked.");
    } finally {
      setIsSubmitting(false);
    }
  }

  function beginDive() {
    if (!currentPrompt || isSubmitting) return;
    setErrorMessage("");
    setPreviewZoneIndex(null);
    if (hasProgress) void startServerPrompt(currentPrompt);
    else {
      setPhase("reading");
    }
  }

  function continueDive() {
    if (questionIndex >= prompts.length - 1) {
      setPhase("complete");
      return;
    }
    setQuestionIndex((index) => index + 1);
    setResult(null);
    setAnswerDeadline(null);
    setErrorMessage("");
    setPhase("reading");
  }

  function startFreshTestRun() {
    if (process.env.NODE_ENV === "production") return;
    try {
      window.localStorage.setItem(testModeKey, "1");
      window.localStorage.setItem(testAnonymousIdKey, window.crypto.randomUUID());
      window.location.reload();
    } catch {
      setErrorMessage("Browser storage is unavailable, so a fresh test run could not be created.");
    }
  }

  function restoreSavedPlayer() {
    if (process.env.NODE_ENV === "production") return;
    window.localStorage.removeItem(testModeKey);
    window.location.reload();
  }

  async function skipRound() {
    if (!currentPrompt || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await fetch("/api/timeout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: currentPrompt.id, anonId: getAnonymousId() }),
      });
    } catch {
      // The local round still ends if the timeout record cannot be reached.
    } finally {
      setIsSubmitting(false);
      revealTimeout("Prompt skipped.");
    }
  }

  async function copyShareCard() {
    const lines = loggedAnswers.map(({ tier, points }) => `> ${(tier ?? "No match").padEnd(19, " ")} ${points}`);
    const shareText = [
      "Edge Case | Daily Dive",
      `Depth: ${currentZone.name} (${score}/700)`,
      ...lines,
      "",
      "edgecase / preview",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(shareText);
      setShareMessage("Copied to clipboard");
    } catch {
      setShareMessage("Clipboard unavailable in this browser");
    }
  }

  const progress = (phase === "complete" ? 7 : questionIndex) / 7 * 100;
  const previewEnabled = process.env.NODE_ENV !== "production";
  const activePhase = phase === "reading" || phase === "answering";

  return (
    <div className="appShell" data-zone={visualZone.index} data-phase={phase}>
      <StackCanvas score={visualScore} diving={isDiving} onDescentComplete={finishDescent} />
      <div className="crtOverlay" aria-hidden="true" />
      <div className="toast" role="status" aria-live="polite">{shareMessage}</div>
      <div className="pageFrame">
        <header className="topbar">
          <Link className="brand" href="/" aria-label="EdgeCase home">
            <PixelDuckIcon small />
            <span><strong>EdgeCase</strong><small>DAILY DIVE</small></span>
          </Link>
          <div className="hud">
            <div><span>PROMPT</span><strong>{String(Math.min(questionIndex + 1, 7)).padStart(2, "0")}/07</strong></div>
            <i />
            <div className="hudLayer" style={{ color: visualZone.color }}>
              <b style={{ backgroundColor: visualZone.color }} />
              <strong>{visualZone.index.replace(/^0/, "L")}: {visualZone.name.toUpperCase()}</strong>
            </div>
          </div>
          <div className="topActions">
            <div className="scorePill"><span>SCORE</span><strong>{score}</strong><small>/700</small></div>
            <button className="helpButton" type="button" aria-label="How to play" onClick={() => setRulesOpen(true)}>?</button>
          </div>
        </header>

        <div className="skyline">
          <span className="duckStatus" style={{ color: visualZone.color }}>🦆 DUCK.EXE // {isDiving ? `DIVING ▼ ${Math.round(score)} PTS` : `${visualZone.name.toUpperCase()} (${Math.round(visualScore)} PTS)`}</span>
        </div>

        <main className="playLayout">
          <aside className="stackPanel" aria-label="Computer stack depth">
            <div className="stackTitle"><strong>▼ SYSTEM STACK</strong><span style={{ color: visualZone.color }}>{Math.round(visualScore)} PTS / {visualZone.ring}</span></div>
            <ol className="stackLadder">
              {zones.map((zone, index) => {
                const selected = zone.index === visualZone.index;
                const reached = score >= zone.score;
                return (
                  <li key={zone.index}>
                    <button type="button" className={`stackZone ${selected ? "zoneSelected" : ""} ${reached ? "zoneReached" : ""}`} disabled={!previewEnabled} onClick={() => setPreviewZoneIndex((current) => current === index ? null : index)} title={previewEnabled ? `Preview ${zone.name} layer` : undefined} aria-pressed={previewEnabled ? selected : undefined}>
                      <span className="zoneName"><i style={{ backgroundColor: zone.color }} />{zone.index.replace(/^0/, "")}. {zone.name}</span>
                      <span className="zoneScore">{selected ? "🦆" : `${zone.score}+`}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {previewEnabled && previewZoneIndex !== null && <button className="clearPreview" type="button" onClick={() => setPreviewZoneIndex(null)}>RETURN TO YOUR SCORE</button>}
          </aside>

          {phase !== "diving" && <section className="gameColumn" aria-live="polite">
            <div className="roundCard">
              <div className="cardTopline">
                <span className="roundTag">{phase === "ready" ? "DAILY DIVE" : `PROMPT ${questionIndex + 1} OF 7`}</span>
                <span className="phaseTag" data-phase={phase}>{phase === "reading" ? "READ PROMPT…" : phase === "answering" ? "CLOCK RUNNING" : phase === "revealed" ? "ROUND COMPLETE" : phase === "complete" ? "DIVE COMPLETE" : phase === "error" ? "SYSTEM ERROR" : "READY"}</span>
              </div>

              <div className="progressTrack" aria-label={`${questionIndex} of 7 prompts completed`}>
                <span style={{ width: `${progress}%` }} />
              </div>

              {phase === "loading" && <div className="messagePanel"><span className="loadingMark" /><p>Loading today&apos;s prompts…</p></div>}
              {phase === "error" && <div className="messagePanel"><p className="eyebrow">COULDN&apos;T START THE DIVE</p><p>{errorMessage}</p><button type="button" className="textButton" onClick={() => window.location.reload()}>Try again ↗</button></div>}

              {phase === "ready" && (
                <div className="startPanel">
                  <div className="startDuck"><PixelDuckIcon /></div>
                  <span className="eyebrow">EDGECASE / DAILY DIVE</span>
                  <h1>{hasProgress ? <>WELCOME<br /><em>BACK.</em></> : <>DESCEND<br /><em>THE STACK</em></>}</h1>
                  <p>Seven computer science prompts. Give a valid answer—the rarer it is, the deeper your rubber duck dives toward silicon.</p>
                  <div className="tierLegend">
                    {tiers.map(({ tier, points }) => <div className={`tierCard ${tierClass[tier]}`} key={tier}><span>{tier === "Undefined Behavior" ? "UNDEF. BEHAV." : tier.toUpperCase()}</span><strong>+{points}</strong></div>)}
                  </div>
                  {errorMessage && <p className="errorLine" role="alert">{errorMessage}</p>}
                  <button className="primaryButton" disabled={isSubmitting || !currentPrompt} onClick={beginDive}>{isSubmitting ? "STARTING…" : hasProgress ? "RESUME DESCENT" : "▶ START DAILY DIVE"}</button>
                </div>
              )}

              {activePhase && currentPrompt && (
                <div className="promptPanel">
                  <div className="promptMeta"><span className="categoryChip">{currentPrompt.category}</span><span>QUESTION {questionIndex + 1} / 07</span></div>
                  <div className="promptCard">
                    <h1>{currentPrompt.text}</h1>
                    <p>The rarer your valid answer, the deeper your duck dives.</p>
                  </div>
                  <GameTimer
                    key={questionIndex}
                    phase={phase as "reading" | "answering"}
                    deadline={answerDeadline}
                    isSubmitting={isSubmitting}
                    onReadingComplete={onReadingComplete}
                    onTimeout={onAnswerTimeout}
                  />

                  {phase === "answering" && (
                    <AnswerForm
                      errorMessage={errorMessage}
                      isSubmitting={isSubmitting}
                      onSubmit={submitAnswer}
                      onSkip={() => { void skipRound(); }}
                    />
                  )}
                </div>
              )}

              {phase === "revealed" && result && currentPrompt && (
                <div className="revealPanel">
                  <p className="eyebrow">{result.tier ? "ANSWER LOCKED" : "PROMPT COMPLETE"}</p>
                  <h1>{result.tier?.toUpperCase() ?? (result.timed_out ? "TIME IS UP." : "ROUND COMPLETE.")}</h1>
                  {result.canonical && <p className="canonicalAnswer">{result.canonical}</p>}
                  <p className="revealNote">{result.note}</p>
                  <div className={`resultBadge ${result.tier ? tierClass[result.tier] : ""}`}><span>{result.tier ?? "NO SCORE"}</span><strong>+{result.points} PTS</strong></div>
                  <button className="primaryButton" type="button" disabled={isSubmitting} onClick={continueDive}>{questionIndex === prompts.length - 1 ? "VIEW FINAL STACK TRACE 🏁" : `DESCEND TO NEXT ROUND (${questionIndex + 2}/7) →`}</button>
                </div>
              )}

              {phase === "complete" && (
                <div className="resultPanel">
                  <p className="eyebrow">DIVE COMPLETE · 7 FRAMES</p>
                  <h1>YOU MADE IT TO<br /><em>{currentZone.name.toUpperCase()}.</em></h1>
                  <div className="finalScore"><strong>{score}</strong><span>/700 PTS</span></div>
                  <div className="shareCard">
                    <div className="shareHeading"><span>EDGECASE · DAILY DIVE</span><strong>{currentZone.name.toUpperCase()}</strong></div>
                    <div className="shareFrames">{loggedAnswers.map((logged, index) => <div className="shareFrame" key={`${index}-${logged.tier ?? "skip"}`}><span>{String(index + 1).padStart(2, "0")}</span><strong>{logged.tier ?? "No match"}</strong><b>+{logged.points}</b></div>)}</div>
                    <div className="shareFooter"><span>DEPTH {currentZone.index} / 08</span><span>edgecase / preview</span></div>
                  </div>
                  <button className="primaryButton" type="button" onClick={copyShareCard}>COPY SPOILER-FREE RESULT ↗</button>
                  <p className="shareMessage" role="status" aria-live="polite">{shareMessage}</p>
                </div>
              )}
            </div>
          </section>}
        </main>

        <footer className="footer"><span>EDGECASE · DAILY DIVE</span><span>SEVEN PROMPTS. ONE STACK.</span>{previewEnabled && <div className="devTools"><button type="button" onClick={startFreshTestRun}>NEW TEST RUN</button><button type="button" onClick={restoreSavedPlayer}>RESTORE SAVED PLAYER</button></div>}</footer>
      </div>

      {rulesOpen && <div className="modalBackdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRulesOpen(false); }}><section className="rulesModal" role="dialog" aria-modal="true" aria-labelledby="rulesTitle"><div className="modalHeader"><h2 id="rulesTitle">HOW TO PLAY EDGECASE</h2><button type="button" aria-label="Close rules" onClick={() => setRulesOpen(false)}>✕</button></div><div className="rulesCopy"><p><strong>1. Seven prompts.</strong> Each round gives you a computer science category and a 20 second answer clock.</p><p><strong>2. Rare answers score more.</strong> Every accepted answer earns points based on its editorial tier.</p><p><strong>3. Descend the stack.</strong> Your score moves the rubber duck from Application toward Silicon.</p><p><strong>4. Keep trying.</strong> Unrecognized answers do not end your turn. A timeout scores zero.</p></div><button className="secondaryButton" type="button" onClick={() => setRulesOpen(false)}>GOT IT</button></section></div>}
    </div>
  );
}
