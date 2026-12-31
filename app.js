const STORAGE_KEY = "english_pyqs_progress_v2";
const DATA_URL = "./english_by_topic.json";
const DEFAULT_SET_SIZE = 180;

const TOPIC_SPECS = [
  { key: "Words", label: "Words", setSize: DEFAULT_SET_SIZE },
  { key: "PhrasalVerbs", label: "Phrasal Verbs", setSize: DEFAULT_SET_SIZE },
  { key: "OneWords", label: "One Words", setSize: DEFAULT_SET_SIZE },
  { key: "Idioms", label: "Idioms", setSize: DEFAULT_SET_SIZE },
  { key: "Error", label: "Error Spotting", setSize: DEFAULT_SET_SIZE }
];

const BORDER_PALETTE = [
  "#38bdf8", "#f97316", "#a855f7", "#22c55e",
  "#eab308", "#ec4899", "#14b8a6", "#f43f5e",
  "#6366f1", "#84cc16", "#06b6d4", "#d946ef"
];

const state = {
  rawByTopic: {},
  topics: [],
  view: "topics", // "topics" | "sets" | "quiz" | "summary"
  activeTopicKey: null,
  activeSetIndex: null,
  session: null,
  progress: loadProgress(),
  storageAvailable: true,
  dialogReturnFocusEl: null
};

const els = {
  backBtn: document.getElementById("backBtn"),
  pageTitle: document.getElementById("pageTitle"),
  topbarMeta: document.getElementById("topbarMeta"),
  viewContainer: document.getElementById("viewContainer"),
  dialogBackdrop: document.getElementById("dialogBackdrop"),
  dialogBox: document.getElementById("dialogBox"),
  dialogCloseBtn: document.getElementById("dialogCloseBtn"),
  dialogTitle: document.getElementById("dialogTitle"),
  dialogMessage: document.getElementById("dialogMessage"),
  dialogActions: document.getElementById("dialogActions")
};

function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { version: 2, sets: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.sets !== "object" || parsed.sets === null) {
      return { version: 2, sets: {} };
    }
    return { version: 2, sets: parsed.sets };
  } catch {
    state.storageAvailable = false;
    return { version: 2, sets: {} };
  }
}

function saveProgress() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    state.storageAvailable = true;
  } catch {
    state.storageAvailable = false;
  }
}

function setKey(topicKey, setIndex) {
  return `${topicKey}::${setIndex}`;
}

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function getSetRecord(topicKey, setIndex) {
  const key = setKey(topicKey, setIndex);
  const existing = state.progress.sets[key];
  if (!isPlainObject(existing)) {
    state.progress.sets[key] = {
      status: "unstarted", // "unstarted" | "in_progress" | "completed"
      currentIndex: 0,
      answers: {},       // qId -> chosenOriginalKey
      wrongIds: [],      // qId[]
      optionOrders: {},  // qId -> shuffled original key array
      lastScore: null
    };
    return state.progress.sets[key];
  }

  existing.status = ["unstarted", "in_progress", "completed"].includes(existing.status)
    ? existing.status
    : "unstarted";
  existing.currentIndex = Number.isInteger(existing.currentIndex) && existing.currentIndex >= 0
    ? existing.currentIndex
    : 0;
  existing.answers = isPlainObject(existing.answers) ? existing.answers : {};
  existing.wrongIds = Array.isArray(existing.wrongIds)
    ? Array.from(new Set(existing.wrongIds.filter((id) => typeof id === "string")))
    : [];
  existing.optionOrders = isPlainObject(existing.optionOrders) ? existing.optionOrders : {};
  existing.lastScore = isPlainObject(existing.lastScore) ? existing.lastScore : null;

  return existing;
}

function normalizeTopicKey(targetKey, availableKeys) {
  if (availableKeys.includes(targetKey)) return targetKey;
  const norm = targetKey.toLowerCase().replace(/[^a-z0-9]/g, "");
  return availableKeys.find(
    (k) => k.toLowerCase().replace(/[^a-z0-9]/g, "") === norm
  ) || null;
}

function normalizeText(str) {
  return String(str || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function extractCorrectKey(questionObj) {
  const ans = String(questionObj.answer || "").trim();
  const opts = isPlainObject(questionObj.options) ? questionObj.options : {};
  const optKeys = Object.keys(opts);
  if (!optKeys.length) return null;

  // Handles "(a) abide by", "a. abide by", "c) Quadruped"
  const prefixMatch = ans.match(/^\(?([a-z])\)?[\s).:-]/i);
  if (prefixMatch) {
    const candidate = prefixMatch[1].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(opts, candidate)) {
      return candidate;
    }
  }

  // Handles Words.txt style where Answer is raw option text without "(b)"
  const ansNorm = normalizeText(ans);
  if (ansNorm) {
    for (const [key, val] of Object.entries(opts)) {
      if (normalizeText(val) === ansNorm) return key;
    }
  }

  // Handles stripped prefix text match
  const strippedAns = ans.replace(/^\(?[a-z]\)?[\s).:-]*/i, "");
  const strippedNorm = normalizeText(strippedAns);
  if (strippedNorm) {
    for (const [key, val] of Object.entries(opts)) {
      if (normalizeText(val) === strippedNorm) return key;
    }
  }

  // Do not silently invent a wrong answer key when ambiguous/unmatched
  return null;
}

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildTopics(rawByTopic) {
  const availableKeys = isPlainObject(rawByTopic) ? Object.keys(rawByTopic) : [];
  return TOPIC_SPECS.map((spec, tIdx) => {
    const matchedKey = normalizeTopicKey(spec.key, availableKeys);
    const allQuestions = matchedKey && Array.isArray(rawByTopic[matchedKey])
      ? rawByTopic[matchedKey]
      : [];

    const seenIds = new Map();
    const sets = [];
    const chunkSize = spec.setSize || DEFAULT_SET_SIZE;

    for (let cursor = 0; cursor < allQuestions.length; cursor += chunkSize) {
      const slice = allQuestions.slice(cursor, cursor + chunkSize).map((q, qIdx) => {
        const safeQ = isPlainObject(q) ? q : {};
        const options = isPlainObject(safeQ.options) ? safeQ.options : {};
        const baseId = typeof safeQ.id === "string" && safeQ.id.trim()
          ? safeQ.id.trim()
          : `${spec.key}_s${sets.length + 1}_q${cursor + qIdx + 1}`;
        const count = (seenIds.get(baseId) || 0) + 1;
        seenIds.set(baseId, count);
        const uniqueId = count === 1 ? baseId : `${baseId}__dup${count}`;

        return {
          ...safeQ,
          id: uniqueId,
          question: String(safeQ.question ?? ""),
          options,
          answer: String(safeQ.answer ?? ""),
          correctKey: extractCorrectKey({ ...safeQ, options })
        };
      });

      sets.push({
        index: sets.length,
        label: `Set ${sets.length + 1}`,
        questions: slice
      });
    }

    return {
      key: spec.key,
      label: spec.label,
      color: BORDER_PALETTE[tIdx % BORDER_PALETTE.length],
      totalQuestions: allQuestions.length,
      sets
    };
  });
}

function getFocusableDialogElements() {
  const nodes = [els.dialogCloseBtn, ...els.dialogActions.querySelectorAll("button")];
  return nodes.filter((el) => el && !el.disabled && !el.hidden);
}

function closeDialog() {
  els.dialogBackdrop.hidden = true;
  els.dialogActions.innerHTML = "";
  const prevFocus = state.dialogReturnFocusEl;
  state.dialogReturnFocusEl = null;
  if (prevFocus && typeof prevFocus.focus === "function") {
    prevFocus.focus();
  }
}

function openDialog(title, message, actions) {
  state.dialogReturnFocusEl = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  els.dialogTitle.textContent = title;
  els.dialogMessage.textContent = message;
  els.dialogActions.innerHTML = "";

  for (const act of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${act.primary ? "btn-primary" : ""}`;
    btn.textContent = act.label;
    btn.addEventListener("click", () => {
      closeDialog();
      if (typeof act.onClick === "function") act.onClick();
    });
    els.dialogActions.appendChild(btn);
  }

  els.dialogBackdrop.hidden = false;
  const focusables = getFocusableDialogElements();
  (focusables[1] || focusables[0])?.focus();
}

function buildOptionOrders(questions, existingOrders = {}, forceReshuffle = false) {
  const orders = {};
  for (const q of questions) {
    const keys = Object.keys(q.options || {});
    const existing = existingOrders[q.id];
    const isValidExisting =
      !forceReshuffle &&
      Array.isArray(existing) &&
      existing.length === keys.length &&
      new Set(existing).size === keys.length &&
      keys.every((k) => existing.includes(k));

    orders[q.id] = isValidExisting ? existing.slice() : shuffleArray(keys);
  }
  return orders;
}

function recomputeWrongIds(setObj, answersMap) {
  const wrongIds = [];
  for (const q of setObj.questions) {
    const chosen = answersMap[q.id];
    if (!chosen) continue;
    if (!q.correctKey || chosen !== q.correctKey) {
      wrongIds.push(q.id);
    }
  }
  return wrongIds;
}

function computeScore(questions, answersMap) {
  let correct = 0;
  let wrong = 0;
  for (const q of questions) {
    const chosen = answersMap[q.id];
    if (!chosen) continue;
    if (q.correctKey && chosen === q.correctKey) correct += 1;
    else wrong += 1;
  }
  return { correct, wrong, total: questions.length };
}

function getSetBorderColor(topicObj, setIndex) {
  const topicColorIdx = BORDER_PALETTE.indexOf(topicObj.color);
  const offset = topicColorIdx >= 0 ? topicColorIdx + 1 : 1;
  return BORDER_PALETTE[(setIndex + offset) % BORDER_PALETTE.length];
}

function startSession(topicObj, setObj, mode, customQuestionIds = null) {
  const rec = getSetRecord(topicObj.key, setObj.index);
  let questions = setObj.questions;
  const isWrongOnly = mode === "wrong_only";

  if (isWrongOnly) {
    const idSet = new Set(customQuestionIds || rec.wrongIds || []);
    questions = setObj.questions.filter((q) => idSet.has(q.id));
  }

  if (!questions.length) {
    openDialog("No Questions", "There are no questions available for this selection.", [
      { label: "OK", primary: true, onClick: () => {} }
    ]);
    return;
  }

  if (mode === "restart") {
    const freshOrders = buildOptionOrders(questions, {}, true);
    rec.status = "in_progress";
    rec.currentIndex = 0;
    rec.answers = {};
    rec.wrongIds = [];
    rec.optionOrders = freshOrders;
    saveProgress();

    state.session = {
      topicKey: topicObj.key,
      setIndex: setObj.index,
      mode: "restart",
      isWrongOnly: false,
      reviewMode: false,
      questions,
      optionOrders: freshOrders,
      answers: rec.answers,
      wrongOnlyAnswers: {},
      currentIndex: 0,
      lastScore: null
    };
  } else if (mode === "wrong_only") {
    const freshOrders = buildOptionOrders(questions, {}, true);
    state.session = {
      topicKey: topicObj.key,
      setIndex: setObj.index,
      mode: "wrong_only",
      isWrongOnly: true,
      reviewMode: false,
      questions,
      optionOrders: freshOrders,
      answers: rec.answers,
      wrongOnlyAnswers: {},
      currentIndex: 0,
      lastScore: null
    };
  } else if (mode === "review") {
    const orders = buildOptionOrders(questions, rec.optionOrders, false);
    rec.optionOrders = orders;
    saveProgress();

    state.session = {
      topicKey: topicObj.key,
      setIndex: setObj.index,
      mode: "review",
      isWrongOnly: false,
      reviewMode: true,
      questions,
      optionOrders: orders,
      answers: { ...rec.answers },
      wrongOnlyAnswers: {},
      currentIndex: 0,
      lastScore: rec.lastScore
    };
  } else {
    const orders = buildOptionOrders(questions, rec.optionOrders, false);
    if (rec.status !== "completed") {
      rec.status = "in_progress";
    }
    rec.optionOrders = orders;
    saveProgress();

    state.session = {
      topicKey: topicObj.key,
      setIndex: setObj.index,
      mode: "resume",
      isWrongOnly: false,
      reviewMode: false,
      questions,
      optionOrders: orders,
      answers: rec.answers,
      wrongOnlyAnswers: {},
      currentIndex: Math.min(rec.currentIndex || 0, questions.length - 1),
      lastScore: null
    };
  }

  state.activeTopicKey = topicObj.key;
  state.activeSetIndex = setObj.index;
  state.view = "quiz";
  render();
}

function handleSetClick(topicObj, setObj) {
  const rec = getSetRecord(topicObj.key, setObj.index);
  const answeredCount = Object.keys(rec.answers || {}).length;

  if (!setObj.questions.length) {
    openDialog("Empty Set", `${topicObj.label} — ${setObj.label} has 0 questions.`, [
      { label: "Cancel", primary: true, onClick: () => {} }
    ]);
    return;
  }

  if (rec.status === "completed") {
    const actions = [
      { label: "Review", onClick: () => startSession(topicObj, setObj, "review") },
      { label: "Restart", onClick: () => startSession(topicObj, setObj, "restart") }
    ];
    if (rec.wrongIds.length > 0) {
      actions.push({
        label: `Reattempt Wrong (${rec.wrongIds.length})`,
        onClick: () => startSession(topicObj, setObj, "wrong_only", rec.wrongIds)
      });
    }
    actions.push({ label: "Cancel", primary: true, onClick: () => {} });

    openDialog(
      `${topicObj.label} — ${setObj.label}`,
      "This set is already completed. Choose how you want to proceed.",
      actions
    );
    return;
  }

  if (rec.status === "in_progress" || answeredCount > 0) {
    openDialog(
      `${topicObj.label} — ${setObj.label}`,
      "You have an unfinished attempt on this set.",
      [
        { label: "Resume", primary: true, onClick: () => startSession(topicObj, setObj, "resume") },
        { label: "Restart", onClick: () => startSession(topicObj, setObj, "restart") },
        { label: "Cancel", onClick: () => {} }
      ]
    );
    return;
  }

  startSession(topicObj, setObj, "resume");
}

function renderTopicsView() {
  els.pageTitle.textContent = "English PYQs";
  els.backBtn.hidden = true;
  els.topbarMeta.classList.remove("is-review");
  const totalQ = state.topics.reduce((acc, t) => acc + t.totalQuestions, 0);
  els.topbarMeta.textContent = state.storageAvailable
    ? `5 Topics • ${totalQ} Qs`
    : `5 Topics • ${totalQ} Qs • Storage Off`;

  const grid = document.createElement("div");
  grid.className = "grid-menu";

  for (const topicObj of state.topics) {
    const doneSets = topicObj.sets.filter(
      (st) => getSetRecord(topicObj.key, st.index).status === "completed"
    ).length;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tile-card";
    btn.style.setProperty("--tile-color", topicObj.color);

    const titleEl = document.createElement("span");
    titleEl.className = "tile-title";
    titleEl.textContent = topicObj.label;

    const subEl = document.createElement("span");
    subEl.className = "tile-sub";
    subEl.textContent = `${topicObj.sets.length} sets • ${topicObj.totalQuestions} questions`;

    const statusEl = document.createElement("span");
    statusEl.className = "tile-status";
    statusEl.textContent = `${doneSets}/${topicObj.sets.length} completed`;

    btn.append(titleEl, subEl, statusEl);
    btn.addEventListener("click", () => {
      state.activeTopicKey = topicObj.key;
      state.view = "sets";
      render();
    });
    grid.appendChild(btn);
  }

  els.viewContainer.replaceChildren(grid);
}

function renderSetsView() {
  const topicObj = state.topics.find((t) => t.key === state.activeTopicKey);
  if (!topicObj) {
    state.view = "topics";
    renderTopicsView();
    return;
  }

  els.pageTitle.textContent = topicObj.label;
  els.backBtn.hidden = false;
  els.topbarMeta.classList.remove("is-review");
  els.topbarMeta.textContent = `${topicObj.sets.length} sets`;

  const grid = document.createElement("div");
  grid.className = "grid-menu";

  for (const setObj of topicObj.sets) {
    const rec = getSetRecord(topicObj.key, setObj.index);
    const border = getSetBorderColor(topicObj, setObj.index);
    const answeredCount = Object.keys(rec.answers).length;

    let statusText = "Not started";
    if (rec.status === "completed" && rec.lastScore) {
      statusText = `Completed (${rec.lastScore.correct}/${rec.lastScore.total})`;
    } else if (rec.status === "in_progress" || answeredCount > 0) {
      statusText = `In progress (${answeredCount}/${setObj.questions.length})`;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tile-card";
    btn.style.setProperty("--tile-color", border);

    const titleEl = document.createElement("span");
    titleEl.className = "tile-title";
    titleEl.textContent = setObj.label;

    const subEl = document.createElement("span");
    subEl.className = "tile-sub";
    subEl.textContent = `${setObj.questions.length} questions`;

    const statusEl = document.createElement("span");
    statusEl.className = "tile-status";
    statusEl.textContent = statusText;

    btn.append(titleEl, subEl, statusEl);
    btn.addEventListener("click", () => handleSetClick(topicObj, setObj));
    grid.appendChild(btn);
  }

  els.viewContainer.replaceChildren(grid);
}

function renderQuizView() {
  const sess = state.session;
  const topicObj = state.topics.find((t) => t.key === sess?.topicKey);
  const setObj = topicObj?.sets[sess?.setIndex];
  if (!sess || !topicObj || !setObj) {
    state.view = "topics";
    render();
    return;
  }

  const q = sess.questions[sess.currentIndex];
  const activeAnswers = sess.isWrongOnly ? sess.wrongOnlyAnswers : sess.answers;
  const chosenKey = activeAnswers[q.id] || null;
  const isAnswered = chosenKey !== null;
  const isLast = sess.currentIndex === sess.questions.length - 1;
  const order = sess.optionOrders[q.id] || Object.keys(q.options || {});

  els.pageTitle.textContent = `${topicObj.label} — ${setObj.label}${sess.isWrongOnly ? " (Wrong Only)" : ""}`;
  els.backBtn.hidden = false;
  els.topbarMeta.textContent = sess.reviewMode ? "Review Mode" : "Active Quiz";
  els.topbarMeta.classList.toggle("is-review", Boolean(sess.reviewMode));

  const card = document.createElement("div");
  card.className = "quiz-card";

  const progress = document.createElement("div");
  progress.className = "quiz-progress";
  progress.textContent = `Question ${sess.currentIndex + 1} of ${sess.questions.length}`;
  card.appendChild(progress);

  const qEl = document.createElement("h2");
  qEl.className = "quiz-question";
  qEl.textContent = q.question;
  card.appendChild(qEl);

  const optList = document.createElement("div");
  optList.className = "options-list";

  order.forEach((origKey, displayIdx) => {
    const displayLetter = String.fromCharCode(97 + displayIdx);
    const optBtn = document.createElement("button");
    optBtn.type = "button";
    optBtn.className = "option-btn";
    optBtn.disabled = isAnswered || sess.reviewMode;

    if (isAnswered || sess.reviewMode) {
      if (q.correctKey && origKey === q.correctKey) {
        optBtn.classList.add("is-correct");
      } else if (origKey === chosenKey && chosenKey !== q.correctKey) {
        optBtn.classList.add("is-wrong");
      }
    }

    optBtn.textContent = `${displayLetter}. ${q.options[origKey] ?? ""}`;
    optBtn.addEventListener("click", () => {
      if (activeAnswers[q.id] || sess.reviewMode) return;
      activeAnswers[q.id] = origKey;

      const rec = getSetRecord(topicObj.key, setObj.index);
      if (!sess.isWrongOnly) {
        rec.answers[q.id] = origKey;
        rec.currentIndex = sess.currentIndex;
        if (rec.status !== "completed") rec.status = "in_progress";
        rec.wrongIds = recomputeWrongIds(setObj, rec.answers);
        saveProgress();
      }
      renderQuizView();
    });
    optList.appendChild(optBtn);
  });

  card.appendChild(optList);

  if (isAnswered || sess.reviewMode) {
    const note = document.createElement("div");
    note.className = "quiz-answer-note";
    if (q.correctKey) {
      const correctIdx = order.indexOf(q.correctKey);
      const shuffledLetter = correctIdx >= 0 ? String.fromCharCode(97 + correctIdx) : "?";
      note.textContent = `Correct option now: (${shuffledLetter}) • Answer: ${q.answer}`;
    } else {
      note.textContent = `Answer key unmatched in source • Answer: ${q.answer}`;
    }
    card.appendChild(note);
  }

  const nav = document.createElement("div");
  nav.className = "nav-bar";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "btn";
  prevBtn.textContent = "Previous";
  prevBtn.disabled = sess.currentIndex === 0;
  prevBtn.addEventListener("click", () => {
    sess.currentIndex -= 1;
    if (!sess.isWrongOnly && !sess.reviewMode) {
      getSetRecord(topicObj.key, setObj.index).currentIndex = sess.currentIndex;
      saveProgress();
    }
    renderQuizView();
  });

  const nextOrDoneBtn = document.createElement("button");
  nextOrDoneBtn.type = "button";
  nextOrDoneBtn.className = "btn btn-primary";
  nextOrDoneBtn.textContent = isLast ? "Done" : "Next";
  nextOrDoneBtn.disabled = !sess.reviewMode && !isAnswered;
  nextOrDoneBtn.addEventListener("click", () => {
    if (!isLast) {
      sess.currentIndex += 1;
      if (!sess.isWrongOnly && !sess.reviewMode) {
        getSetRecord(topicObj.key, setObj.index).currentIndex = sess.currentIndex;
        saveProgress();
      }
      renderQuizView();
      return;
    }

    const rec = getSetRecord(topicObj.key, setObj.index);
    const score = computeScore(sess.questions, activeAnswers);

    if (sess.isWrongOnly) {
      const merged = { ...rec.answers, ...sess.wrongOnlyAnswers };
      rec.answers = merged;
      rec.wrongIds = recomputeWrongIds(setObj, merged);
      if (rec.status === "completed") {
        rec.lastScore = computeScore(setObj.questions, merged);
      }
      saveProgress();
    } else if (!sess.reviewMode) {
      rec.status = "completed";
      rec.lastScore = score;
      rec.wrongIds = recomputeWrongIds(setObj, rec.answers);
      saveProgress();
    }

    sess.lastScore = score;
    state.view = "summary";
    render();
  });

  nav.append(prevBtn, nextOrDoneBtn);
  card.appendChild(nav);

  els.viewContainer.replaceChildren(card);
}

function createStatCard(label, valueText) {
  const box = document.createElement("div");
  box.className = "summary-stat";
  const span = document.createElement("span");
  span.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = valueText;
  box.append(span, strong);
  return box;
}

function renderSummaryView() {
  const sess = state.session;
  const topicObj = state.topics.find((t) => t.key === sess?.topicKey);
  const setObj = topicObj?.sets[sess?.setIndex];
  if (!sess || !topicObj || !setObj) {
    state.view = "topics";
    render();
    return;
  }

  const activeAnswers = sess.isWrongOnly ? sess.wrongOnlyAnswers : sess.answers;
  const score = sess.lastScore || computeScore(sess.questions, activeAnswers);
  const rec = getSetRecord(topicObj.key, setObj.index);
  const wrongIds = rec.wrongIds;

  els.pageTitle.textContent = `${topicObj.label} — ${setObj.label} Result`;
  els.backBtn.hidden = false;
  els.topbarMeta.classList.remove("is-review");
  els.topbarMeta.textContent = sess.isWrongOnly ? "Wrong-Only Summary" : "Summary";

  const wrapper = document.createElement("div");

  const grid = document.createElement("div");
  grid.className = "summary-grid";
  grid.append(
    createStatCard("Correct", `${score.correct} / ${score.total}`),
    createStatCard("Wrong", `${score.wrong} / ${score.total}`),
    createStatCard("Wrong Pool", `${wrongIds.length}`)
  );
  wrapper.appendChild(grid);

  const actions = document.createElement("div");
  actions.className = "nav-bar";

  const reviewBtn = document.createElement("button");
  reviewBtn.type = "button";
  reviewBtn.className = "btn";
  reviewBtn.textContent = "Review";
  reviewBtn.addEventListener("click", () => startSession(topicObj, setObj, "review"));

  const restartBtn = document.createElement("button");
  restartBtn.type = "button";
  restartBtn.className = "btn";
  restartBtn.textContent = "Restart";
  restartBtn.addEventListener("click", () => startSession(topicObj, setObj, "restart"));

  const wrongBtn = document.createElement("button");
  wrongBtn.type = "button";
  wrongBtn.className = "btn";
  wrongBtn.textContent = `Reattempt Wrong (${wrongIds.length})`;
  wrongBtn.disabled = wrongIds.length === 0;
  wrongBtn.addEventListener("click", () => startSession(topicObj, setObj, "wrong_only", wrongIds));

  const nextSetObj = topicObj.sets[setObj.index + 1] || null;
  const nextQuizBtn = document.createElement("button");
  nextQuizBtn.type = "button";
  nextQuizBtn.className = "btn btn-primary";
  nextQuizBtn.textContent = "Next Quiz";
  nextQuizBtn.disabled = !nextSetObj;
  nextQuizBtn.addEventListener("click", () => {
    if (nextSetObj) handleSetClick(topicObj, nextSetObj);
  });

  actions.append(reviewBtn, restartBtn, wrongBtn, nextQuizBtn);
  wrapper.appendChild(actions);

  els.viewContainer.replaceChildren(wrapper);
}

function render() {
  if (state.view === "topics") renderTopicsView();
  else if (state.view === "sets") renderSetsView();
  else if (state.view === "quiz") renderQuizView();
  else if (state.view === "summary") renderSummaryView();
}

els.backBtn.addEventListener("click", () => {
  if (state.view === "quiz" || state.view === "summary") {
    state.view = "sets";
    state.session = null;
    render();
  } else if (state.view === "sets") {
    state.view = "topics";
    state.activeTopicKey = null;
    render();
  }
});

els.dialogCloseBtn.addEventListener("click", closeDialog);

els.dialogBackdrop.addEventListener("click", (event) => {
  if (event.target === els.dialogBackdrop) closeDialog();
});

document.addEventListener("keydown", (event) => {
  if (els.dialogBackdrop.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDialog();
    return;
  }
  if (event.key === "Tab") {
    const focusables = getFocusableDialogElements();
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

async function init() {
  try {
    const res = await fetch(DATA_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!isPlainObject(data)) throw new Error("Invalid JSON root object");
    state.rawByTopic = data;
    state.topics = buildTopics(state.rawByTopic);
    render();
  } catch (err) {
    const box = document.createElement("div");
    box.className = "notice-box";
    const msg = err instanceof Error ? err.message : String(err);
    box.textContent = `Failed to load english_by_topic.json (${msg}). Serve this folder over HTTP (for example, python -m http.server) rather than opening file://.`;
    els.viewContainer.replaceChildren(box);
  }
}

init();