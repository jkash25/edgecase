"use client";

import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

type Candidate = {
  id: string; text: string; category: string; scopeNotes: string; exclusions: string[];
  editorialRationale: string; approved: boolean; status: string; answers: unknown[];
  scheduledDate?: string; scheduledPosition?: number;
};
type Batch = { id: string; brief_id: string; model: string; status: string; content: { candidates: Candidate[]; [key: string]: unknown }; created_at: string };
type ScheduleRow = { game_date: string; position: number; prompt_id: string; prompt: { text: string; category: string } | null };

const starterBrief = {
  id: "programming-languages",
  goal: "Build a broad, clearly qualified prompt with both familiar and niche answers.",
  topic: "Programming languages",
  audience: "People with a mix of general and professional computer science knowledge.",
  promptRequirements: ["Answers must be programming languages, not frameworks, libraries, or markup languages.", "Allow general-purpose and domain-specific languages."],
  exclusions: ["Frameworks", "Libraries", "Markup languages"],
  editorialNotes: "Wikidata classifications can be incomplete; require editor review.",
  sourceQueries: [{
    id: "wikidata-programming-languages", kind: "wikidata_sparql", title: "Wikidata programming language records",
    query: "SELECT ?item ?itemLabel ?itemDescription WHERE { ?item wdt:P31 wd:Q9143 . SERVICE wikibase:label { bd:serviceParam wikibase:language \"en\". } } LIMIT 300",
  }],
};

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "The request could not be completed.");
  return body;
}

export default function AdminPage() {
  const [configured, setConfigured] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [batches, setBatches] = useState<Batch[]>([]);
  const [schedule, setSchedule] = useState<ScheduleRow[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [selectedCandidateId, setSelectedCandidateId] = useState("");
  const [candidateDraft, setCandidateDraft] = useState<string | null>(null);
  const [briefDraft, setBriefDraft] = useState(JSON.stringify(starterBrief, null, 2));
  const [gameDate, setGameDate] = useState("");
  const [position, setPosition] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    const result = await api("/api/admin/batches");
    setBatches(result.batches ?? []);
    setSchedule(result.schedule ?? []);
  }, []);

  useEffect(() => {
    api("/api/admin/session").then((result) => {
      setConfigured(result.configured);
      setAuthenticated(result.authenticated);
    }).catch((cause) => setError(cause.message));
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    let active = true;
    api("/api/admin/batches").then((result) => {
      if (!active) return;
      setBatches(result.batches ?? []);
      setSchedule(result.schedule ?? []);
      setSelectedCandidateId("");
      setCandidateDraft(null);
    }).catch((cause) => {
      if (active) setError(cause.message);
    });
    return () => { active = false; };
  }, [authenticated]);

  const selectedBatch = batches.find((batch) => batch.id === selectedBatchId) ?? batches[0];
  const candidates = selectedBatch?.content.candidates ?? [];
  const selectedCandidate = candidates.find((candidate) => candidate.id === selectedCandidateId) ?? candidates.find((candidate) => candidate.status !== "scheduled");
  const openCandidates = useMemo(() => batches.flatMap((batch) => batch.content.candidates
    .filter((candidate) => candidate.status !== "scheduled")
    .map((candidate) => ({ batchId: batch.id, batchName: batch.brief_id, candidate }))), [batches]);

  const candidateDraftValue = candidateDraft ?? (selectedCandidate ? JSON.stringify(selectedCandidate, null, 2) : "");

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Something went wrong."); }
    finally { setBusy(false); }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      await api("/api/admin/session", { method: "POST", body: JSON.stringify({ password }) });
      setPassword(""); setSelectedBatchId(""); setSelectedCandidateId(""); setCandidateDraft(null); setAuthenticated(true); setNotice("Signed in.");
    });
  }

  async function uploadBatch(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await run(async () => {
      const content = JSON.parse(await file.text());
      const result = await api("/api/admin/batches", { method: "POST", body: JSON.stringify(content) });
      await refresh(); setSelectedBatchId(result.id); setSelectedCandidateId(""); setCandidateDraft(null); setNotice("Batch added to the review queue.");
    });
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const brief = JSON.parse(briefDraft);
      const result = await api("/api/admin/generate", { method: "POST", body: JSON.stringify(brief) });
      await refresh(); setSelectedBatchId(result.id); setSelectedCandidateId(""); setCandidateDraft(null); setNotice(`Generated ${result.candidateCount} prompt candidates. Review all answers and citations before scheduling.`);
    });
  }

  function updateCurrentBatch(candidate: Candidate) {
    if (!selectedBatch) return;
    const content = { ...selectedBatch.content, candidates: selectedBatch.content.candidates.map((item) => item.id === candidate.id ? candidate : item) };
    setBatches((all) => all.map((batch) => batch.id === selectedBatch.id ? { ...batch, content } : batch));
  }

  async function saveCandidate() {
    if (!selectedBatch) throw new Error("Choose a review batch first.");
    const candidate = JSON.parse(candidateDraftValue) as Candidate;
    const content = { ...selectedBatch.content, candidates: selectedBatch.content.candidates.map((item) => item.id === candidate.id ? candidate : item) };
    await api("/api/admin/batches", { method: "PUT", body: JSON.stringify({ id: selectedBatch.id, content }) });
    await refresh(); setNotice("Candidate edits saved.");
  }

  async function scheduleCandidate() {
    if (!selectedBatch || !selectedCandidate) throw new Error("Choose a prompt candidate first.");
    await saveCandidate();
    await api("/api/admin/schedule", { method: "POST", body: JSON.stringify({ batchId: selectedBatch.id, candidateId: selectedCandidate.id, gameDate, position }) });
    await refresh(); setSelectedCandidateId(""); setCandidateDraft(null); setNotice(`${selectedCandidate.id} approved for ${gameDate}, slot ${position}.`);
  }

  if (!configured) return <main className="admin-shell"><section className="admin-panel"><p className="admin-eyebrow">EDITORIAL ACCESS</p><h1>Admin login isn’t configured</h1><p>Add ADMIN_PASSWORD and ADMIN_SESSION_SECRET to the production environment before opening the editorial dashboard.</p></section></main>;

  if (!authenticated) return <main className="admin-shell"><section className="admin-login admin-panel"><Link className="admin-brand" href="/">EDGECASE <span>/ ADMIN</span></Link><p className="admin-eyebrow">PRIVATE EDITORIAL WORKSPACE</p><h1>Review the next descent.</h1><p>Generate source-backed prompt batches, check every answer, then schedule the approved questions into upcoming daily sets.</p><form onSubmit={login}><label htmlFor="admin-password">Admin password</label><input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /><button className="admin-primary" disabled={busy}>{busy ? "SIGNING IN…" : "SIGN IN"}</button></form>{error && <p className="admin-error">{error}</p>}</section></main>;

  return <main className="admin-shell">
    <header className="admin-header"><div><Link className="admin-brand" href="/">EDGECASE <span>/ ADMIN</span></Link><p className="admin-eyebrow">EDITORIAL CONTROL ROOM</p><h1>Build the next few days.</h1></div><button className="admin-quiet" onClick={() => run(async () => { await api("/api/admin/session", { method: "DELETE" }); setAuthenticated(false); setSelectedBatchId(""); setSelectedCandidateId(""); setCandidateDraft(null); })}>SIGN OUT</button></header>
    {error && <div className="admin-alert admin-error">{error}</div>}{notice && <div className="admin-alert admin-notice">{notice}</div>}

    <section className="admin-panel admin-generate"><div className="admin-section-head"><div><p className="admin-eyebrow">01 / GENERATE</p><h2>Draft source-backed candidates</h2></div><span className="admin-muted">LLM output stays in review</span></div>
      <form onSubmit={generate} className="admin-form"><label htmlFor="brief-json">Prompt brief JSON <span>— adjust topic, acceptance criteria, and structured sources</span></label><textarea id="brief-json" className="admin-code" rows={13} value={briefDraft} onChange={(event) => setBriefDraft(event.target.value)} /><button className="admin-primary" disabled={busy}>{busy ? "COLLECTING SOURCES & DRAFTING…" : "GENERATE REVIEW BATCH"}</button></form>
      <div className="admin-inline-upload"><label htmlFor="batch-upload">Or add a batch generated locally</label><input id="batch-upload" type="file" accept="application/json,.json" onChange={uploadBatch} /></div>
    </section>

    <section className="admin-workspace"><div className="admin-panel admin-queue"><div className="admin-section-head"><div><p className="admin-eyebrow">02 / REVIEW</p><h2>Candidate queue <b>{openCandidates.length}</b></h2></div><button className="admin-quiet" onClick={() => run(refresh)}>REFRESH</button></div>
      {!batches.length && <p className="admin-empty">No batches yet. Generate a batch or upload one to begin.</p>}
      {batches.map((batch) => <div className="admin-batch" key={batch.id}><button className={`admin-batch-title ${selectedBatch?.id === batch.id ? "is-selected" : ""}`} onClick={() => { setSelectedBatchId(batch.id); const nextCandidate = batch.content.candidates.find((candidate) => candidate.status !== "scheduled"); setSelectedCandidateId(nextCandidate?.id ?? ""); setCandidateDraft(nextCandidate ? JSON.stringify(nextCandidate, null, 2) : null); }}><strong>{batch.brief_id}</strong><span>{batch.status} · {new Date(batch.created_at).toLocaleDateString()}</span></button>
        {selectedBatch?.id === batch.id && batch.content.candidates.map((candidate) => <button className={`admin-candidate-link ${selectedCandidate?.id === candidate.id ? "is-selected" : ""}`} key={candidate.id} onClick={() => { setSelectedCandidateId(candidate.id); setCandidateDraft(JSON.stringify(candidate, null, 2)); }}><span>{candidate.status === "scheduled" ? "✓" : "◇"}</span><span>{candidate.text}</span></button>)}
      </div>)}
    </div>

    <div className="admin-panel admin-review"><div className="admin-section-head"><div><p className="admin-eyebrow">03 / EDIT & SCHEDULE</p><h2>{selectedCandidate?.text ?? "Choose a prompt"}</h2></div></div>
      {selectedCandidate && selectedBatch && selectedCandidate.status !== "scheduled" ? <>
        <p className="admin-review-note">Review the wording, answer bank, aliases, source citations, and tier estimates in this candidate JSON. The daily game only receives it when you schedule it.</p>
        <textarea aria-label="Edit prompt candidate JSON" className="admin-code admin-candidate-editor" value={candidateDraftValue} onChange={(event) => { setCandidateDraft(event.target.value); try { updateCurrentBatch(JSON.parse(event.target.value)); } catch { /* wait for valid JSON before updating the queue snapshot */ } }} />
        <button className="admin-secondary" disabled={busy} onClick={() => run(saveCandidate)}>SAVE REVIEW EDITS</button>
        <div className="admin-schedule-form"><p className="admin-eyebrow">APPROVE & SCHEDULE</p><div className="admin-schedule-fields"><label>Date<input type="date" value={gameDate} onChange={(event) => setGameDate(event.target.value)} min={new Date().toISOString().slice(0, 10)} /></label><label>Daily slot<select value={position} onChange={(event) => setPosition(Number(event.target.value))}>{[1,2,3,4,5,6,7].map((slot) => <option key={slot} value={slot}>{slot}</option>)}</select></label></div><button className="admin-primary" disabled={busy || !gameDate} onClick={() => run(scheduleCandidate)}>{busy ? "SCHEDULING…" : "APPROVE & ADD TO DAILY SET"}</button><p className="admin-muted">Each date needs seven unique prompts. Slots already in use are protected.</p></div>
      </> : <p className="admin-empty">Select an unscheduled candidate to inspect and approve it.</p>}
    </div></section>

    <section className="admin-panel admin-upcoming"><div className="admin-section-head"><div><p className="admin-eyebrow">04 / UPCOMING</p><h2>Scheduled daily sets</h2></div><span className="admin-muted">{schedule.length} slots reserved</span></div>
      {!schedule.length ? <p className="admin-empty">No future prompts scheduled yet.</p> : <div className="admin-schedule-list">{schedule.map((item) => <div className="admin-schedule-row" key={`${item.game_date}-${item.position}`}><time>{item.game_date}</time><span className="admin-slot">{String(item.position).padStart(2, "0")}</span><span>{item.prompt?.text ?? item.prompt_id}</span><small>{item.prompt?.category ?? ""}</small></div>)}</div>}
    </section>
  </main>;
}
