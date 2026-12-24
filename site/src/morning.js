/**
 * The morning edition: one published night as a deck of cards. It opens in any
 * browser, and inside Telegram as a Mini App. It reads nothing about the reader.
 */
import { checkLog } from "./log.js";
import { isOn, play, setNight, setSound, wake } from "./sound.js";

const NIGHTS = ["2026-12-23-code-change", "2026-12-23-debate", "2026-12-22-unattended", "2026-12-23-pull-requests", "2026-12-22-first-try"];
const stage = document.querySelector("#stage");
const steps = document.querySelector("#steps");
const back = document.querySelector("#back");
const next = document.querySelector("#next");
const soundButton = document.querySelector("#sound");
const inTelegram = location.hash.includes("tgWebApp");
const guesses = new Map();
let telegram;
let night;
let cards = [];
let at = 0;
let soundStarted = false;

/** make("p", { className }, "text", child): text is always set as text, never as HTML. */
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null));
  return node;
}

const card = (...children) => make("section", { className: "card" }, ...children);
const link = (href, text, className = "link") => make("a", { href, className, target: "_blank", rel: "noopener" }, text);
const list = (items) => make("ul", {}, ...items.map((item) => make("li", {}, item)));
const buzz = (kind) => telegram?.HapticFeedback?.notificationOccurred(kind);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function clock(time, ringing) {
  const [hour, minute] = time.split(":").map((part) => Number.parseInt(part, 10));
  const turn = (angle, length, width) => `<line x1="100" y1="118" x2="100" y2="${118 - length}" stroke="#17233b" stroke-width="${width}" stroke-linecap="round" transform="rotate(${angle} 100 118)"/>`;
  const box = make("div", { className: ringing ? "ringing" : "" });
  // Only the two numbers above go into this markup.
  box.innerHTML = `<svg class="clock" viewBox="0 0 200 210" aria-hidden="true"><g class="bells"><path d="M52 176 38 200M148 176l14 24" stroke="#17233b" stroke-width="10" stroke-linecap="round"/><path d="M28 72a34 34 0 0 1 56-34zM172 72a34 34 0 0 0-56-34z" fill="#b8391f"/><path class="hammer" d="M100 44V22M90 22h20" stroke="#17233b" stroke-width="8" stroke-linecap="round"/><circle cx="100" cy="118" r="76" fill="#b8391f"/><circle cx="100" cy="118" r="61" fill="#fffaf0"/>${turn((hour % 12) * 30 + minute / 2, 32, 8)}${turn(minute * 6, 47, 5)}<circle cx="100" cy="118" r="6" fill="#b8391f"/></g></svg>`;
  return box;
}

function cover() {
  const real = night.alarms.filter((alarm) => alarm.real).length;
  return card(
    clock(night.ended, true),
    make("h1", {}, `${plural(night.alarms.length, "alarm", "alarms")} went off. ${plural(real, "is", "are")} worth getting up for.`),
    make("p", {}, "Can you tell which? For each one, choose to snooze it or get up. Then see what the night crew found."),
    make("p", { className: "note" }, `${night.note} It ran from ${night.started} to ${night.ended}.`),
  );
}

function answerText(alarm, gotUp) {
  if (alarm.real && gotUp) return "Good call.";
  if (alarm.real) return "You slept through a real one.";
  return gotUp ? "You got up for nothing." : "Good call. Stay in bed.";
}

function alarmCard(alarm) {
  const box = card(clock(night.ended, !guesses.has(alarm.id)), make("h2", {}, alarm.problem), make("p", {}, `Alarm ${night.alarms.indexOf(alarm) + 1} of ${night.alarms.length}: ${alarm.package} ${alarm.version}, ${alarm.severity.toLowerCase()} severity.`), make("p", { className: "note" }, alarm.cve || alarm.id));
  box.classList.add("alarm");
  const reveal = () => {
    const gotUp = guesses.get(alarm.id);
    box.querySelector(".ringing")?.classList.remove("ringing");
    box.querySelector(".row")?.remove();
    box.append(make("div", { className: "answer" }, make("span", { className: `stamp ${alarm.real ? "real" : "noise"}` }, alarm.real ? "Real" : "Noise"), make("h3", { style: "margin: 14px 0 6px" }, answerText(alarm, gotUp)), make("p", {}, alarm.why)));
    next.hidden = false;
  };
  const choose = (gotUp) => {
    if (guesses.has(alarm.id)) return;
    guesses.set(alarm.id, gotUp);
    startSound();
    play(alarm.real ? "buzz" : "wax", 0.5);
    buzz(gotUp === alarm.real ? "success" : "error");
    reveal();
  };
  if (guesses.has(alarm.id)) {
    reveal();
    return box;
  }
  box.append(make("div", { className: "row" }, make("button", { type: "button", className: "quiet", onclick: () => choose(false) }, "Snooze"), make("button", { type: "button", onclick: () => choose(true) }, "Get up")));
  dragToChoose(box, choose);
  return box;
}

/** Drag left to snooze, right to get up. The two buttons do the same. */
function dragToChoose(box, choose) {
  let from = null;
  const settle = () => {
    from = null;
    box.style.transform = "";
  };
  box.addEventListener("pointerdown", (event) => {
    if (!event.target.closest("button")) from = event.clientX;
  });
  box.addEventListener("pointermove", (event) => {
    if (from === null) return;
    const moved = event.clientX - from;
    box.style.transform = `translateX(${moved * 0.6}px) rotate(${moved / 40}deg)`;
  });
  box.addEventListener("pointerup", (event) => {
    if (from === null) return;
    const moved = event.clientX - from;
    settle();
    if (Math.abs(moved) > 70) choose(moved > 0);
  });
  box.addEventListener("pointercancel", settle);
  box.addEventListener("pointerleave", settle);
}

const WORDS = { affected: "Real", not_affected: "Noise", under_investigation: "Not sure" };
const tone = (decision) => (decision === "affected" ? "real" : "noise");

function changedCard() {
  return card(
    make("h2", {}, "The crew changed its mind."),
    make("p", {}, "The app’s code changed during the night, so the crew checked again. It withdrew these answers, signed the withdrawals and gave new ones."),
    make("ul", {}, ...night.changes.map((change) => make("li", {}, make("b", {}, `${change.package}: ${night.alarms.find((alarm) => alarm.id === change.id)?.problem ?? change.id}`), make("div", { className: "flip" }, make("span", { className: tone(change.from) }, WORDS[change.from] ?? change.from), make("i", { ariaLabel: "became" }, "→"), make("span", { className: tone(change.to) }, WORDS[change.to] ?? change.to)), make("p", { className: "note" }, `New answer at ${change.at}`)))),
  );
}

function disputeCard(dispute) {
  return card(
    make("h2", {}, dispute.title),
    make("p", {}, `Can anyone reach the weak spot in ${dispute.package}? The crew voted. One “yes” with a reason is enough to raise the alarm.`),
    make("div", { className: "votes" }, ...dispute.votes.map((vote) => make("div", { className: vote.reachable ? "vote yes" : "vote" }, make("b", {}, vote.who), make("span", {}, vote.reachable ? "Yes, it can" : "No, it can’t")))),
    dispute.note ? make("p", {}, dispute.note) : null,
    make("details", {}, make("summary", {}, "Read the objection"), ...dispute.votes.filter((vote) => vote.reachable).map((vote) => make("p", {}, `${vote.who}: ${vote.detail}`))),
  );
}

function needsCard() {
  const items = night.needs.map((need) => make("li", {}, make("p", {}, need.text), need.url ? make("p", { style: "margin-top: 10px" }, link(need.url, `Open pull request #${need.pullRequest}`, "link quiet")) : null));
  return card(make("h2", {}, "What needs you"), items.length ? make("ul", {}, ...items) : make("p", {}, "Nothing. Finish your coffee."), make("p", { className: "note" }, "Lucubra never merges. That part is yours."));
}

function wrongCard() {
  return card(make("h2", {}, "What went wrong"), night.wrong.length ? list(night.wrong) : make("p", {}, "Nothing went wrong."));
}

function learnedCard() {
  return card(make("h2", {}, "What the crew learned"), make("p", {}, "These notes go to the next night’s agents. They expire after 14 days, and none of them can change an answer."), list(night.learned));
}

function crewCard() {
  return card(make("h2", {}, "Who did what"), make("ul", {}, ...night.crew.map(([who, what]) => make("li", {}, make("b", {}, who), what))));
}

function sealCard() {
  const verdict = make("p", { className: "verdict" }, "Every answer is signed. Press the seal to check them all on this device.");
  const dots = night.log.leaves.map(() => make("i"));
  const seal = make("button", { type: "button", className: "seal" }, "Check the seal");
  seal.addEventListener("click", async () => {
    seal.disabled = true;
    startSound();
    dots.forEach((dot) => { dot.className = ""; });
    try {
      const result = await checkLog(night.log, async (index, ok) => {
        dots[index].className = ok ? "ok" : "bad";
        play("tick", 0.3, 1 + index / 40);
        await new Promise((done) => { setTimeout(done, 45); });
      });
      seal.classList.toggle("pass", result.ok);
      seal.textContent = result.ok ? "Genuine" : "Broken";
      verdict.textContent = result.ok ? `All ${dots.length} entries are signed, and none was changed.` : "This log does not check out. Do not trust it.";
      play(result.ok ? "wax" : "buzz", 0.5);
      buzz(result.ok ? "success" : "error");
    } catch {
      seal.textContent = "Not checked";
      verdict.textContent = "This browser cannot check Ed25519 signatures. Run lucubra verify instead.";
    }
    seal.disabled = false;
  });
  return card(make("h2", {}, "Don’t take my word for it."), seal, make("div", { className: "entries", ariaHidden: "true" }, ...dots), verdict);
}

function endCard() {
  const right = night.alarms.filter((alarm) => guesses.get(alarm.id) === alarm.real).length;
  const played = guesses.size === night.alarms.length;
  const others = NIGHTS.filter((name) => name !== night.name);
  const share = `https://t.me/share/url?url=${encodeURIComponent(`${location.origin}/morning.html?night=${night.name}`)}&text=${encodeURIComponent(played ? `I got ${right} of ${night.alarms.length} alarms right. Snooze or get up?` : "Snooze or get up?")}`;
  return card(
    make("h2", {}, played ? `You got ${right} of ${night.alarms.length} right.` : "That’s the morning."),
    make("p", {}, "The crew needed evidence for each answer. All of it is in the full report."),
    make("div", { className: "row" }, link(`/nights/${night.name}.html`, "Read the full report"), link(share, "Share on Telegram", "link quiet")),
    make("h3", { style: "margin-top: 8px" }, "Other nights"),
    make("ul", {}, ...others.map((name) => make("li", {}, make("a", { href: `?night=${name}${location.hash}` }, night.titles[name])))),
  );
}

function deck() {
  return [
    cover,
    ...night.alarms.map((alarm) => () => alarmCard(alarm)),
    ...(night.changes.length ? [changedCard] : []),
    ...night.disputes.map((dispute) => () => disputeCard(dispute)),
    needsCard,
    wrongCard,
    ...(night.learned?.length ? [learnedCard] : []),
    crewCard,
    sealCard,
    endCard,
  ];
}

function show(index, focus = true) {
  at = Math.min(Math.max(index, 0), cards.length - 1);
  const alarm = night.alarms[at - 1];
  back.hidden = at === 0;
  next.hidden = at === cards.length - 1 || Boolean(alarm && !guesses.has(alarm.id));
  next.textContent = at === 0 ? "Start the morning" : "Next";
  stage.replaceChildren(cards[at]());
  steps.replaceChildren(...cards.map((_, i) => make("li", { className: i <= at ? "done" : "" })));
  document.documentElement.style.setProperty("--p", String(at / (cards.length - 1)));
  if (focus) stage.focus({ preventScroll: true });
  scrollTo(0, 0);
  if (telegram) telegram.BackButton[at === 0 ? "hide" : "show"]();
  if (at === cards.length - 1) play("birds", 0.5);
}

function drawSound() {
  const audible = soundStarted && isOn();
  soundButton.textContent = audible ? "Sound on" : "Sound off";
  soundButton.setAttribute("aria-pressed", String(audible));
}

/** Browsers allow sound only after a tap, so this runs from one. */
function startSound() {
  if (soundStarted || !isOn()) return;
  soundStarted = true;
  setNight(false);
  drawSound();
  wake().catch((error) => console.error("Lucubra morning:", error));
}

function go(step) {
  startSound();
  play("page", 0.4);
  telegram?.HapticFeedback?.impactOccurred("light");
  show(at + step);
}

/** Telegram's own script loads only inside Telegram, so other visitors never call it. */
async function joinTelegram() {
  if (!inTelegram) return;
  await new Promise((done) => {
    const script = make("script", { src: "https://telegram.org/js/telegram-web-app.js", onload: done, onerror: done });
    document.head.append(script);
  });
  telegram = globalThis.Telegram?.WebApp;
  if (!telegram) return;
  telegram.ready();
  telegram.expand();
  if (telegram.isVersionAtLeast("6.1")) {
    telegram.setHeaderColor("#0b0e14");
    telegram.BackButton.onClick(() => go(-1));
  }
}

async function start() {
  await joinTelegram();
  const asked = new URLSearchParams(location.search).get("night");
  const name = NIGHTS.includes(asked) ? asked : NIGHTS[0];
  const response = await fetch(`/nights/${name}.json`);
  if (!response.ok) throw new Error(`the report for ${name} did not load (${response.status})`);
  night = await response.json();
  cards = deck();
  show(0, false);
}

next.addEventListener("click", () => go(1));
back.addEventListener("click", () => go(-1));
soundButton.addEventListener("click", () => {
  if (soundStarted) setSound(!isOn());
  else {
    setSound(true);
    startSound();
  }
  drawSound();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "ArrowRight" && !next.hidden) go(1);
  if (event.key === "ArrowLeft" && !back.hidden) go(-1);
});
start().catch((error) => {
  console.error("Lucubra morning:", error);
  stage.replaceChildren(make("p", { className: "loading" }, "The report did not load. Please try again."));
});
