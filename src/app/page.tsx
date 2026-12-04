"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

type Prompt = {
  id: string;
  text: string;
  category: string;
};

type TierInfo = { tier: Tier; points: number };

type Tier = "Happy Path" | "Boilerplate" | "Corner Case" | "Heisenbug" | "Undefined Behavior";

type AnswerResult = {
  matched: boolean;
  canonical: string | null;
  tier: Tier | null;
  points: number;
  note: string;
  timed_out?: boolean;
};

type LoggedAnswer = {
  tier: Tier | null;
  points: number;
  timedOut: boolean;
};

type Phase = "loading" | "ready" | "answering" | "revealed" | "complete" | "error";

const promptDuration = 20;
const anonymousIdKey = "edgecase:anonymous-id:v1";
let volatileAnonymousId: string | null = null;

function getAnonymousId() {
  try {
    const savedId = window.localStorage.getItem(anonymousIdKey);
    if (savedId) return savedId;
    const id = window.crypto.randomUUID();
    window.localStorage.setItem(anonymousIdKey, id);
    return id;
  } catch {
    volatileAnonymousId ??= window.crypto.randomUUID();
    return volatileAnonymousId;
  }
}

const zones = [
  { name: "Application", score: 0, index: "01", scene: "application" },
  { name: "Framework", score: 60, index: "02", scene: "framework" },
  { name: "Runtime", score: 160, index: "03", scene: "runtime" },
  { name: "Kernel", score: 260, index: "04", scene: "kernel" },
  { name: "Firmware", score: 360, index: "05", scene: "firmware" },
  { name: "Microarchitecture", score: 460, index: "06", scene: "microarchitecture" },
  { name: "Logic Gates", score: 560, index: "07", scene: "logic" },
  { name: "Silicon", score: 640, index: "08", scene: "silicon" },
];

function getZone(score: number) {
  return zones.filter((zone) => score >= zone.score).at(-1) ?? zones[0];
}

function getDepthProgress(score: number) {
  const zoneIndex = zones.findIndex((zone, index) => {
    const nextZone = zones[index + 1];
    return score >= zone.score && (!nextZone || score < nextZone.score);
  });
  const currentIndex = Math.max(0, zoneIndex);
  const zone = zones[currentIndex];
  const nextZone = zones[currentIndex + 1];
  if (!nextZone) return 100;
  const interval = nextZone.score - zone.score;
  const fraction = interval > 0 ? Math.min(1, (score - zone.score) / interval) : 0;
  return ((currentIndex + fraction) / (zones.length - 1)) * 100;
}

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

function PixelDuck() {
  return (
    <svg className="pixel-duck" viewBox="0 0 48 48" role="img" aria-label="Your depth marker">
      <g shapeRendering="crispEdges">
        <rect x="16" y="4" width="16" height="4" className="duck-helmet" />
        <rect x="12" y="8" width="24" height="4" className="duck-helmet" />
        <rect x="8" y="12" width="32" height="4" className="duck-helmet" />
        <rect x="8" y="16" width="4" height="8" className="duck-helmet" />
        <rect x="36" y="16" width="4" height="8" className="duck-helmet" />
        <rect x="12" y="16" width="24" height="4" className="duck-glass" />
        <rect x="12" y="20" width="28" height="4" className="duck-body" />
        <rect x="8" y="24" width="32" height="8" className="duck-body" />
        <rect x="4" y="28" width="8" height="4" className="duck-beak" />
        <rect x="12" y="32" width="24" height="4" className="duck-body" />
        <rect x="16" y="36" width="16" height="4" className="duck-body" />
        <rect x="16" y="24" width="4" height="4" className="duck-eye" />
        <rect x="16" y="40" width="8" height="4" className="duck-foot" />
        <rect x="28" y="40" width="8" height="4" className="duck-foot" />
      </g>
    </svg>
  );
}

function ZoneArt({ scene }: { scene: string }) {
  if (scene === "application") {
    return (
      <div className="scene-art app-art">
        <div className="app-window"><i /><i /><i /><span /><b /></div>
        <div className="app-keyboard">{Array.from({ length: 18 }, (_, index) => <i key={index} />)}</div>
        <span className="app-cursor">➤</span>
      </div>
    );
  }
  if (scene === "framework") {
    return <div className="scene-art framework-art"><i /><i /><i /><span /><b /></div>;
  }
  if (scene === "runtime") {
    return <div className="scene-art runtime-art"><i>FRAME 03</i><i>FRAME 02</i><i>FRAME 01</i><span /></div>;
  }
  if (scene === "kernel") {
    return <div className="scene-art kernel-art"><b>PID 2048&nbsp; RUN</b><i /><i /><i /><span /></div>;
  }
  if (scene === "firmware") {
    return <div className="scene-art firmware-art"><span>F000: 4E 45 58 54</span><span>F010: 00 1A 80 FF</span><span>F020: 7C 02 10 A0</span><span>F030: 03 00 B1 6E</span></div>;
  }
  if (scene === "microarchitecture") {
    return <div className="scene-art pipeline-art"><i /><i /><i /><i /><b /><span /></div>;
  }
  if (scene === "logic") {
    return <div className="scene-art logic-art"><i>AND</i><i>OR</i><i>NOT</i><span /><b /></div>;
  }
  return <div className="scene-art silicon-art"><i /><i /><i /><i /><i /><i /><i /><i /><b /></div>;
}

export default function Home() {
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [tiers, setTiers] = useState<TierInfo[]>([
    { tier: "Happy Path", points: 10 },
    { tier: "Boilerplate", points: 30 },
    { tier: "Corner Case", points: 60 },
    { tier: "Heisenbug", points: 85 },
    { tier: "Undefined Behavior", points: 100 },
  ]);
  const [phase, setPhase] = useState<Phase>("loading");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(promptDuration);
  const [answer, setAnswer] = useState("");
  const [score, setScore] = useState(0);
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [loggedAnswers, setLoggedAnswers] = useState<LoggedAnswer[]>([]);
  const [hasProgress, setHasProgress] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [shareMessage, setShareMessage] = useState("");

  const currentPrompt = prompts[questionIndex];
  const currentZone = useMemo(() => getZone(score), [score]);

  const revealTimeout = useCallback((note = "Time's up. The next prompt is ready when you are.") => {
    const timeoutResult: AnswerResult = {
      matched: false,
      canonical: null,
      tier: null,
      points: 0,
      note,
      timed_out: true,
    };
    setResult(timeoutResult);
    setLoggedAnswers((answers) => [...answers, { tier: null, points: 0, timedOut: true }]);
    setPhase("revealed");
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadPrompts() {
      try {
        const anonId = getAnonymousId();
        const response = await fetch(`/api/daily?anonId=${encodeURIComponent(anonId)}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error("The daily dive could not be loaded.");
        }
        const data = (await response.json()) as {
          prompts?: Prompt[];
          tiers?: TierInfo[];
          progress?: { promptId: string; tier: string | null; points: number; timedOut: boolean }[];
        };
        if (!Array.isArray(data.prompts) || data.prompts.length !== 7) {
          throw new Error("Today's prompt set is unavailable. Try again shortly.");
        }
        setPrompts(data.prompts);
        if (Array.isArray(data.tiers) && data.tiers.length === 5) setTiers(data.tiers);
        const completed = Array.isArray(data.progress) ? data.progress : [];
        setLoggedAnswers(completed.map(({ tier, points, timedOut }) => ({
          tier: tier as Tier | null,
          points,
          timedOut,
        })));
        setScore(completed.reduce((total, answer) => total + answer.points, 0));
        setQuestionIndex(Math.min(completed.length, data.prompts.length - 1));
        setHasProgress(completed.length > 0);
        setPhase(completed.length >= 7 ? "complete" : "ready");
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setErrorMessage(
          error instanceof Error ? error.message : "Something went wrong loading the game.",
        );
        setPhase("error");
      }
    }

    void loadPrompts();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (phase !== "answering" || isSubmitting) return;
    const timer = window.setTimeout(() => {
      if (secondsLeft === 1) {
        setSecondsLeft(0);
        void fetch("/api/timeout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ promptId: currentPrompt?.id, anonId: getAnonymousId() }),
        }).catch(() => undefined);
        revealTimeout();
      } else {
        setSecondsLeft((time) => time - 1);
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [currentPrompt?.id, isSubmitting, phase, revealTimeout, secondsLeft]);

  async function submitAnswer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedAnswer = answer.trim();
    if (!currentPrompt || !trimmedAnswer || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const response = await fetch("/api/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          promptId: currentPrompt.id,
          input: trimmedAnswer,
          anonId: getAnonymousId(),
        }),
      });
      const data = (await response.json()) as AnswerResult & { error?: string };
      if (!response.ok) {
        throw new Error(data.error ?? "Your answer could not be checked. Please try again.");
      }

      if (data.timed_out) {
        setSecondsLeft(0);
        revealTimeout(data.note);
        return;
      }

      if (!data.matched) {
        setErrorMessage("We don't recognize that answer yet. Try another before time runs out.");
        return;
      }

      setResult(data);
      setScore((total) => total + data.points);
      setLoggedAnswers((answers) => [
        ...answers,
        { tier: data.tier, points: data.points, timedOut: false },
      ]);
      setPhase("revealed");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Your answer could not be checked.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function beginDive() {
    if (!currentPrompt || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const response = await fetch("/api/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: currentPrompt.id, anonId: getAnonymousId() }),
      });
      const data = (await response.json()) as { secondsLeft?: number; timedOut?: boolean; error?: string };
      if (!response.ok) throw new Error(data.error ?? "The prompt could not be started.");
      if (data.timedOut) {
        setSecondsLeft(0);
        revealTimeout();
      } else {
        setSecondsLeft(data.secondsLeft ?? promptDuration);
        setPhase("answering");
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "The prompt could not be started.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function continueDive() {
    if (questionIndex === prompts.length - 1) {
      setPhase("complete");
      return;
    }
    const nextIndex = questionIndex + 1;
    const nextPrompt = prompts[nextIndex];
    if (!nextPrompt || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage("");
    try {
      const response = await fetch("/api/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: nextPrompt.id, anonId: getAnonymousId() }),
      });
      const data = (await response.json()) as { secondsLeft?: number; timedOut?: boolean; error?: string };
      if (!response.ok) throw new Error(data.error ?? "The next prompt could not be started.");
      setQuestionIndex(nextIndex);
      setAnswer("");
      setResult(null);
      if (data.timedOut) {
        setSecondsLeft(0);
        revealTimeout();
      } else {
        setSecondsLeft(data.secondsLeft ?? promptDuration);
        setPhase("answering");
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "The next prompt could not be started.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function copyShareCard() {
    const lines = loggedAnswers.map(({ tier, points }) => {
      const label = tier ?? "No match";
      return `> ${label.padEnd(19, " ")} ${points}`;
    });
    const shareText = [
      `Edge Case | Daily Dive`,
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

  return (
    <main className="app-shell" data-zone={currentZone.index}>
      <div className="descent-world" data-active-scene={currentZone.scene} aria-hidden="true">
        <div
          className="world-track"
          style={{ transform: `translate3d(0, -${getDepthProgress(score) * 7}vh, 0)` }}
        >
          {zones.map((zone) => (
            <section className="world-zone" data-scene={zone.scene} key={zone.index}>
              <div className="world-haze" />
              <div className="world-grid" />
              <ZoneArt scene={zone.scene} />
              <span className="world-zone-label">LAYER {zone.index} / {zone.name}</span>
            </section>
          ))}
        </div>
      </div>
      <header className="topbar">
        <Link className="wordmark" href="/" aria-label="Edge Case home">
          <BrandMark />
          <span>edgecase</span>
        </Link>
        <div className="daily-label">
          <span className="status-dot" />
          <span>DAILY DIVE</span>
          <span className="daily-number">PREVIEW</span>
        </div>
      </header>

      <div className="play-layout">
        <aside className="depth-rail" aria-label={`Depth axis. Current level: ${currentZone.name}`}>
          <div className="rail-heading">STACK</div>
          <div className="rail-track">
            <span className="rail-fill" style={{ height: `${getDepthProgress(score)}%` }} />
            <div className="duck-marker" style={{ top: `${3 + getDepthProgress(score) * 0.94}%` }}>
              <PixelDuck />
            </div>
            <ol className="rail-zones">
              {zones.map((zone) => {
                const reached = score >= zone.score;
                const active = currentZone.name === zone.name;
                return (
                  <li className={`rail-zone ${reached ? "rail-zone-reached" : ""} ${active ? "rail-zone-active" : ""}`} key={zone.index}>
                    <span className="rail-index">{zone.index}</span>
                    <span className="rail-name">{zone.name}</span>
                  </li>
                );
              })}
            </ol>
          </div>
          <div className="rail-bottom">SILICON</div>
        </aside>
        <section className="game-column" aria-live="polite">
          <div className="run-heading">
            <div>
              <p className="eyebrow">CURRENT DEPTH</p>
              <h1>{currentZone.name}</h1>
            </div>
          </div>

          <div className="round-card">
            <div className="card-topline">
              <div className="round-meta">
                  <span className="round-kicker">DAILY DIVE</span>
                <span className="round-date">UTC · PREVIEW SET</span>
              </div>
              {phase !== "complete" && phase !== "error" && (
                <div className="question-count">
                  <span>{String(questionIndex + 1).padStart(2, "0")}</span>
                  <span className="count-divider">/</span>
                  <span>07</span>
                </div>
              )}
            </div>

            <div className="progress-track" aria-label={`${questionIndex} of 7 prompts completed`}>
              <span style={{ width: `${progress}%` }} />
            </div>

            {phase === "loading" && (
              <div className="message-panel">
                <div className="loading-mark" />
                <p>Loading today&apos;s prompts…</p>
              </div>
            )}

            {phase === "ready" && (
              <div className="landing-panel">
                <div className="landing-duck"><PixelDuck /></div>
                <p className="eyebrow">EDGE CASE / DAILY DIVE</p>
                <h2>{hasProgress ? <>Welcome<br /><span>back.</span></> : <>Ready to go<br /><span>deeper?</span></>}</h2>
                <p className="landing-copy">{hasProgress ? "Your dive is saved. Pick up where you left off." : "Seven prompts. Twenty seconds each. Rare answers carry you farther down the stack."}</p>
                <div className="landing-details">
                  <span><strong>07</strong> PROMPTS</span>
                  <span><strong>20s</strong> EACH</span>
                  <span><strong>700</strong> MAX PTS</span>
                </div>
                {errorMessage && <p className="inline-error" role="alert">{errorMessage}</p>}
                <button className="submit-button start-button" disabled={isSubmitting} onClick={beginDive}>
                  {isSubmitting ? "Starting…" : hasProgress ? "Resume descent" : "Begin descent"} <span aria-hidden="true">↓</span>
                </button>
              </div>
            )}

            {phase === "error" && (
              <div className="message-panel">
                <p className="eyebrow">COULDN&apos;T START THE DIVE</p>
                <p>{errorMessage}</p>
                <button className="text-button" onClick={() => window.location.reload()}>
                  Try again <span aria-hidden="true">↗</span>
                </button>
              </div>
            )}

            {phase === "answering" && currentPrompt && (
              <div className="prompt-content">
                <div className="prompt-label">
                  <span className="category-chip">{currentPrompt.category}</span>
                  <span className="round-kicker">QUESTION {questionIndex + 1} / 07</span>
                </div>
                <h2>{currentPrompt.text}</h2>
                <p className="prompt-hint">
                  The rarer the correct answer, the deeper you go.
                </p>

                <div className={`countdown ${secondsLeft <= 5 ? "countdown-urgent" : ""}`} role="timer" aria-label={`${secondsLeft} seconds remaining`}>
                  <div className="countdown-meta"><span>TIME LEFT</span><strong>00:{String(secondsLeft).padStart(2, "0")}</strong></div>
                  <div className="countdown-track"><span style={{ width: `${(secondsLeft / promptDuration) * 100}%` }} /></div>
                </div>

                <form className="answer-form" onSubmit={submitAnswer}>
                  <label className="sr-only" htmlFor="answer">Your answer</label>
                  <input
                    id="answer"
                    autoComplete="off"
                    autoFocus
                    maxLength={120}
                    onChange={(event) => { setAnswer(event.target.value); setErrorMessage(""); }}
                    placeholder="Type an answer…"
                    value={answer}
                  />
                  <button className="submit-button" disabled={!answer.trim() || isSubmitting}>
                    {isSubmitting ? "Checking…" : "Lock it in"}
                    <span aria-hidden="true">↗</span>
                  </button>
                </form>
                {errorMessage && <p className="inline-error" role="alert">{errorMessage}</p>}
                <div className="tier-key" aria-label="Answer tier points">
                  {tiers.map(({ tier, points }) => (
                    <span className={`tier-key-item tier-${tier.toLowerCase().replaceAll(" ", "-")}`} key={tier}>
                      <i aria-hidden="true" />{tier}<b>+{points}</b>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {phase === "revealed" && result && currentPrompt && (
              <div className={`reveal-content ${result.tier ? result.tier.toLowerCase().replaceAll(" ", "-") : "no-tier"}`}>
                {errorMessage && <p className="inline-error" role="alert">{errorMessage}</p>}
                <p className="eyebrow">{result.tier ? "ANSWER LOCKED" : "PROMPT COMPLETE"}</p>
                <h2>{result.tier ?? (loggedAnswers.at(-1)?.timedOut ? "Time is up." : "On to the next.")}</h2>
                {result.canonical && <p className="canonical-answer">{result.canonical}</p>}
                <p className="reveal-note">{result.note}</p>
                <div className={`tier-result ${result.tier ? result.tier.toLowerCase().replaceAll(" ", "-") : "no-tier"}`} key={`${questionIndex}-${result.tier ?? "no-tier"}`}>
                  <span>{result.tier ?? "No score"}</span>
                  <strong>+{result.points}</strong>
                </div>
                <button className="submit-button continue-button" disabled={isSubmitting} onClick={continueDive}>
                  {isSubmitting ? "Starting next prompt…" : questionIndex === prompts.length - 1 ? "See your depth" : "Continue the dive"}
                  <span aria-hidden="true">↗</span>
                </button>
              </div>
            )}

            {phase === "complete" && (
              <div className="result-content">
                <p className="eyebrow">DIVE COMPLETE · 7 FRAMES</p>
                <h2>
                  You made it to
                  <br />
                  <span>{currentZone.name}.</span>
                </h2>
                <div className="final-score">
                  <strong>{score}</strong>
                  <span>/ 700 points</span>
                </div>
                <div className="share-card">
                  <div className="share-card-heading">
                    <span>EDGE CASE · DAILY DIVE</span>
                    <span>{currentZone.name.toUpperCase()}</span>
                  </div>
                  <div className="share-frames">
                    {loggedAnswers.map((loggedAnswer, index) => (
                      <div className="share-frame" key={`${index}-${loggedAnswer.tier ?? "skip"}`}>
                        <span className="frame-index">{String(index + 1).padStart(2, "0")}</span>
                        <span className="frame-tier">{loggedAnswer.tier ?? "No match"}</span>
                        <strong>{loggedAnswer.points}</strong>
                      </div>
                    ))}
                  </div>
                  <div className="share-card-footer">
                    <span>DEPTH {currentZone.index} / 08</span>
                    <span>edgecase / preview</span>
                  </div>
                </div>
                <button className="submit-button continue-button" onClick={copyShareCard}>
                  Copy spoiler-free result <span aria-hidden="true">↗</span>
                </button>
                <p className="share-message" aria-live="polite">{shareMessage}</p>
              </div>
            )}
          </div>

          <div className="footnote">
            <span>01 — 07</span>
            <span>Demo set · sample rarity tiers</span>
            <span className="footnote-mark">EC / 001</span>
          </div>
        </section>


      </div>
      <footer className="page-footer">
        <span>BUILT FOR THE CURIOUS</span>
        <span>DESCEND ONE ANSWER AT A TIME</span>
        <span>© EDGE CASE 2026</span>
      </footer>
    </main>
  );
}
