import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { buildTree, checkLog, readEntry, tamper, toHex } from "./log.js";
import * as sound from "./sound.js";

gsap.registerPlugin(ScrollTrigger);
const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, calm ? Math.min(ms, 60) : ms));

/** Runs a click's follow-up work. A failure is logged and the page stays usable. */
const start = (work) => work.catch((error) => console.error("Lucubra site:", error));

function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/* ---------- the desk behind the page ---------- */
let world = null;
let lampOn = true;
const tip = $("#tip");
let tipTimer = 0;

function showTip(doll, x, y) {
  tip.replaceChildren(make("b", { textContent: doll.name }), ` ${doll.job}`);
  const left = Math.min(Math.max(10, x - tip.offsetWidth / 2), innerWidth - tip.offsetWidth - 10);
  tip.style.transform = `translate(${left}px, ${Math.max(70, y - tip.offsetHeight - 14)}px)`;
  tip.classList.add("on");
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => tip.classList.remove("on"), 2200);
  sound.play("peg", 0.7, 0.9 + doll.index * 0.05);
}

function setLamp(on) {
  lampOn = on;
  world?.setLamp(on);
  const button = $(".lamp");
  button.textContent = on ? "Put out the lamp" : "Light the lamp";
  button.setAttribute("aria-pressed", String(on));
  sound.play(on ? "match" : "lampoff", 0.6);
}

function followScroll() {
  const beats = all("[data-beat]");
  let marks = [];
  const measure = () => {
    marks = beats.map((node) => {
      const box = node.getBoundingClientRect();
      return { name: node.dataset.beat, start: box.top + scrollY, end: box.bottom + scrollY };
    });
    update();
  };
  const update = () => {
    if (!world) return;
    const middle = scrollY + innerHeight / 2;
    let index = marks.findLastIndex((mark) => mark.start <= middle);
    index = Math.max(0, index);
    const here = marks[index];
    const next = marks[index + 1];
    let path = { a: here.name, b: here.name, mix: 0 };
    if (next) {
      // The camera holds on each section and moves around the seam between two.
      const reach = Math.min(innerHeight * 0.5, (here.end - here.start) * 0.4);
      const x = Math.min(1, Math.max(0, (middle - (next.start - reach)) / (reach * 1.5)));
      path = { a: here.name, b: next.name, mix: x * x * (3 - 2 * x) * (2 / 3 + x / 3) };
    }
    const before = marks[index - 1];
    if (before && middle < here.start + Math.min(innerHeight * 0.5, (before.end - before.start) * 0.4) * 0.5) {
      const reach = Math.min(innerHeight * 0.5, (before.end - before.start) * 0.4);
      const x = Math.min(1, (middle - (here.start - reach)) / (reach * 1.5));
      path = { a: before.name, b: here.name, mix: x * x * (3 - 2 * x) * (2 / 3 + x / 3) };
    }
    world.setPath(path);
    sound.setNight(path.b !== "phone" && path.b !== "end" && path.a !== "phone");
  };
  addEventListener("scroll", update, { passive: true });
  addEventListener("resize", measure);
  new ResizeObserver(measure).observe(document.body);
  const seen = new Set();
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) seen[entry.isIntersecting ? "add" : "delete"](entry.target);
    world?.run(seen.size > 0 && !calm);
  });
  for (const beat of beats) watcher.observe(beat);
  measure();
}

async function startWorld() {
  const holder = $(".world");
  try {
    const { createWorld } = await import("./world.js");
    world = await createWorld($("canvas", holder), { calm, onPoke: showTip });
  } catch (error) {
    console.info("The 3D desk is off, so the page shows a still of it.", error);
    return;
  }
  if (calm) world.setLamp(true);
  followScroll();
  if (!calm) world.run(true);
  holder.classList.add("ready");
  addEventListener("pointermove", (event) => world.point(event.clientX, event.clientY), { passive: true });
  document.addEventListener("click", (event) => {
    if (event.target.closest("a, button, input, dialog, video, .chat, .paper, .plug-panel, .stage")) return;
    const hit = world.pick(event.clientX, event.clientY);
    if (hit?.doll) world.poke(hit.doll.name);
    if (hit?.lamp) setLamp(!lampOn);
  });
}

/* ---------- seven alerts ---------- */
const CHECKS = {
  jelly: "Traced the code", probe: "Attacked the app", refuter: "Searched for a way in", tirion_refuter: "Tirion tried to break it", fastpath: "Checked what ships", sonarqube_taint: "SonarQube followed the data",
};

function setUpAlerts(alerts) {
  const board = $("#slips");
  const say = $("#alerts-say");
  const opening = say.textContent;
  const reveal = $("#reveal");
  const again = $("#again");
  const picked = new Set();
  let answered = false;
  let round = 0;

  const slips = alerts.map((alert) => {
    const stamp = make("span", { className: `stamp${alert.real ? " real" : ""}`, textContent: alert.real ? "Real" : "Not affected" });
    stamp.setAttribute("aria-hidden", "true");
    const slip = make("button", { type: "button", className: "slip" }, make("b", { textContent: alert.package }), make("small", { textContent: alert.id }), make("i", { textContent: alert.severity }), stamp);
    slip.dataset.level = alert.severity;
    slip.setAttribute("aria-pressed", "false");
    slip.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M40 30C110 2 262 4 286 74c22 66-58 112-150 114C56 190 4 158 10 98 15 44 92 12 190 18"/></svg>');
    slip.addEventListener("click", () => (answered ? openEvidence(alert) : toggle(alert, slip)));
    board.append(slip);
    return slip;
  });

  function toggle(alert, slip) {
    if (picked.has(alert)) picked.delete(alert);
    else picked.add(alert);
    slip.setAttribute("aria-pressed", String(picked.has(alert)));
    sound.play("slide", 0.6, picked.has(alert) ? 1 : 0.8);
    if (picked.size === 1) say.textContent = "One picked. Which is the other?";
    if (picked.size === 0) say.textContent = opening;
    if (picked.size === 2) start(answer());
  }

  async function answer() {
    if (answered) return;
    answered = true;
    round += 1;
    const mine = round;
    reveal.hidden = true;
    await pause(520);
    const order = [...alerts.keys()].sort((a, b) => Number(alerts[a].real) - Number(alerts[b].real));
    for (const index of order) {
      if (mine !== round) return;
      slips[index].classList.add("done");
      slips[index].classList.toggle("dull", !alerts[index].real);
      slips[index].setAttribute("aria-label", `${alerts[index].package} ${alerts[index].id}: ${alerts[index].real ? "real" : "not affected"}. Open the evidence.`);
      sound.play("wax", alerts[index].real ? 0.9 : 0.55, alerts[index].real ? 0.85 : 1.1);
      await pause(alerts[index].real ? 520 : 230);
    }
    const right = [...picked].filter((alert) => alert.real).length;
    const crew = "The crew took about four and a half minutes, and wrote down why. Open any slip to read it.";
    const lines = [picked.size ? "Neither of those was real." : "Both real ones are in semver.", "You found one of the two.", "You found both."];
    say.textContent = `${lines[right]} ${crew}`;
    again.hidden = false;
    if (right === 2) sound.play("chime", 0.5);
  }

  reveal.addEventListener("click", () => start(answer()));
  again.addEventListener("click", () => {
    round += 1;
    answered = false;
    picked.clear();
    for (const slip of slips) {
      slip.classList.remove("done", "dull");
      slip.setAttribute("aria-pressed", "false");
      slip.removeAttribute("aria-label");
    }
    say.textContent = opening;
    again.hidden = true;
    reveal.hidden = false;
    sound.play("paper", 0.6);
  });
  if (!calm) {
    gsap.from(slips, { y: -340, x: (index) => (index - 3) * 40, rotation: (index) => (index % 2 ? 34 : -28), opacity: 0, duration: 0.75, ease: "power3.out", stagger: { each: 0.075, ease: "power1.in" }, clearProps: "all",
      scrollTrigger: { trigger: board, start: "top 78%", once: true, onEnter: () => slips.forEach((_, index) => setTimeout(() => sound.play("paper", 0.35, 0.9 + index * 0.04), 130 + index * 85)) } });
  }
}

function openEvidence(alert) {
  const dialog = $("#evidence");
  $("#evidence-title").textContent = `${alert.package} ${alert.version}`;
  $("#evidence-lead").textContent = `${alert.id}, ${alert.cve}. ${alert.real ? "Real: the app reaches the vulnerable code, so it needs the upgrade." : "Not affected. This is the evidence, as recorded in the signed log."}`;
  $("#evidence-list").replaceChildren(...alert.checks.flatMap(({ oracle, detail }) => [make("dt", { textContent: CHECKS[oracle] ?? oracle }), make("dd", { textContent: detail })]));
  dialog.showModal();
  dialog.scrollTop = 0;
  sound.play("page", 0.5);
}

/* ---------- how it is proved ---------- */
function setUpSteps() {
  const videos = all(".stage video");
  const steps = all(".steps li");
  const show = (index) => {
    steps.forEach((step, at) => step.classList.toggle("on", at === index));
    videos.forEach((video, at) => {
      video.classList.toggle("on", at === index);
      if (at !== index) return video.pause();
      video.currentTime = 0;
      if (!calm) video.play().catch(() => {});
    });
  };
  show(0);
  steps.forEach((step, index) => ScrollTrigger.create({ trigger: step, start: "top 62%", end: "bottom 62%", onToggle: ({ isActive }) => isActive && show(index) }));
}

/* ---------- pull the plug ---------- */
const STEPS = [
  ["Scout", "finds the alerts", 500], ["Scout", "adds exploit data", 450], ["Triage", "ranks them", 450], ["Tracer", "maps every code path", 1100], ["Prober", "fires requests at the app", 1000], ["Refuter", "looks for a way in", 700],
  ["SonarQube", "asked about data flow", 900], ["Tirion", "tries to break each all-clear", 4200], ["Auditor", "signs the evidence", 700], ["Tirion", "writes the upgrades", 2600], ["Reporter", "writes the morning page", 900],
];

function setUpPlug() {
  const say = $("#journal-say");
  const button = $("#pull");
  const section = $(".plug");
  const rows = STEPS.map(([who, what]) => {
    const state = make("span", { className: "state", textContent: "waiting" });
    const row = make("li", {}, make("span", { className: "mark-box" }), make("b", { textContent: who }), make("span", { textContent: what }), state);
    $("#journal").append(row);
    return { row, state };
  });
  const dark = document.body.appendChild(make("div", { className: "dark-out" }));
  let done = 0;
  let life = 0;
  let mode = "waiting";

  function mark(index, name, text) {
    rows[index].row.className = name;
    rows[index].state.textContent = text;
  }
  async function work() {
    life += 1;
    const mine = life;
    mode = "running";
    button.textContent = "Pull the plug";
    while (done < STEPS.length) {
      mark(done, "started", "started");
      await new Promise((resolve) => setTimeout(resolve, STEPS[done][2]));
      if (mine !== life) return;
      mark(done, "saved", "saved");
      done += 1;
      if (inView) sound.play("tick", 0.3);
    }
    mode = "finished";
    say.textContent = "The night is finished. Nothing was done twice.";
    button.textContent = "Run it again";
    if (inView) sound.play("chime", 0.35);
  }
  function kill() {
    life += 1;
    mode = "dead";
    mark(done, "cut", "cut off");
    section.classList.add("dead");
    world?.setBlackout(true);
    world?.setLamp(false);
    sound.play("unplug", 0.9);
    if (!calm) gsap.fromTo(dark, { opacity: 0.96 }, { opacity: 0, duration: 1.1, ease: "power2.in" });
    say.textContent = `kill -9. No warning, no clean-up. ${STEPS[done][0]} was cut off. ${done} finished ${done === 1 ? "step is" : "steps are"} already saved.`;
    button.textContent = "Start it again";
  }
  function restart() {
    section.classList.remove("dead");
    world?.setBlackout(false);
    world?.setLamp(lampOn);
    sound.play("powerup", 0.6);
    say.textContent = `Omega carries on from the last finished step. ${STEPS[done][0]} starts over, and the ${done} before it ${done === 1 ? "stays" : "stay"} done.`;
    if (!calm) gsap.from(rows.slice(0, done).map(({ row }) => row), { x: -12, duration: 0.4, ease: "power3.out", stagger: 0.03, clearProps: "transform" });
    start(work());
  }
  function reset() {
    done = 0;
    rows.forEach((_, index) => mark(index, "", "waiting"));
    say.textContent = "Pull the plug at any moment.";
    start(work());
  }
  button.addEventListener("click", () => {
    if (mode === "running") kill();
    else if (mode === "dead") restart();
    else reset();
  });
  let inView = false;
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    if (inView && mode === "waiting") reset();
    if (!inView && mode === "dead") restart();
  }, { threshold: 0.35 }).observe($("#journal"));
}

/* ---------- the bot ---------- */
const WAVE = [0.2, 0.5, 0.8, 0.4, 0.7, 1, 0.6, 0.3, 0.55, 0.9, 0.45, 0.25, 0.7, 0.85, 0.5, 0.35, 0.65, 0.95, 0.4, 0.2, 0.5, 0.75, 0.6, 0.3, 0.45, 0.8, 0.35, 0.2];

function voiceNote() {
  const audio = new Audio("/media/voice-note.mp3");
  audio.preload = "none";
  const bars = WAVE.map((height) => {
    const bar = make("i");
    bar.style.setProperty("--h", String(height));
    return bar;
  });
  const button = make("button", { type: "button", ariaLabel: "Play the voice note" });
  const note = make("div", { className: "message voice" }, button, make("div", { className: "wave" }, ...bars), make("span", { textContent: "0:08" }));
  button.addEventListener("click", () => {
    if (audio.paused) start(audio.play());
    else audio.pause();
  });
  const follow = () => {
    note.classList.toggle("playing", !audio.paused);
    button.ariaLabel = audio.paused ? "Play the voice note" : "Pause the voice note";
    const heard = audio.duration ? (audio.currentTime / audio.duration) * bars.length : 0;
    bars.forEach((bar, index) => bar.classList.toggle("heard", index < heard));
    if (!audio.paused) requestAnimationFrame(follow);
  };
  audio.addEventListener("play", follow);
  audio.addEventListener("pause", follow);
  return note;
}

/** The real Mini App, opened over the chat the way Telegram does it. */
function setUpMiniApp() {
  const sheet = $("#mini");
  const behind = [...sheet.parentElement.children].filter((node) => node !== sheet);
  let opener;
  const show = (open) => {
    sheet.hidden = !open;
    for (const node of behind) node.inert = open;
  };
  const close = () => {
    show(false);
    sheet.querySelector("iframe")?.remove(); // stops its sound, and the next opening starts fresh
    opener?.focus({ preventScroll: true });
  };
  for (const button of document.querySelectorAll("[data-mini]")) {
    button.addEventListener("click", () => {
      opener = button;
      if (sheet.hidden) sheet.append(make("iframe", { src: "/morning.html", title: "The morning edition" }));
      show(true);
      sound.play("slide", 0.35, 1.1);
      sheet.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
      $("#mini-close").focus({ preventScroll: true });
    });
  }
  $("#mini-close").addEventListener("click", close);
  sheet.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
}

function setUpBot({ replies, buttons, alerts }) {
  const list = $("#messages");
  list.tabIndex = 0; // so the keyboard can scroll it
  const names = new Map(alerts.flatMap((alert) => [[alert.id.toUpperCase(), alert.id], [alert.cve.toUpperCase(), alert.id]]));
  const add = (node) => {
    list.append(node);
    const top = node.offsetHeight > list.clientHeight * 0.8 ? node.offsetTop - list.offsetTop - 12 : list.scrollHeight;
    list.scrollTo({ top, behavior: calm ? "auto" : "smooth" });
  };
  const say = (html) => add(make("div", { className: "message", innerHTML: html }));
  const lookUp = (text) => {
    const [first = "", ...rest] = text.trim().replace(/^\//, "").split(/\s+/);
    const name = first.toLowerCase();
    if (name === "start") return replies.help;
    if (name === "why" && rest.length) return replies[`why ${names.get(rest.join(" ").toUpperCase())}`] ?? ["No advisory in this report matches that id."];
    return Object.hasOwn(replies, name) && !name.includes(" ") ? replies[name] : replies.unknown;
  };
  async function send(text, label = text) {
    add(make("div", { className: "message mine", textContent: label }));
    sound.play("slide", 0.35, 1.3);
    await pause(480);
    for (const reply of lookUp(text)) say(reply);
    sound.play("buzz", 0.18);
  }
  for (const { text, command } of buttons) {
    const button = make("button", { type: "button", textContent: text });
    button.addEventListener("click", () => start(send(command, text)));
    $("#chat-buttons").append(button);
  }
  const openApp = make("button", { type: "button", className: "wide", textContent: "Open the morning edition" });
  openApp.dataset.mini = "";
  $("#chat-buttons").prepend(openApp);
  setUpMiniApp();
  $("#ask").addEventListener("submit", (event) => {
    event.preventDefault();
    const field = $("#ask-text");
    start(send(field.value.trim() || field.placeholder));
    field.value = "";
  });
  say(replies.report[0]);
  list.append(voiceNote());
  list.scrollTop = 0;
}

/* ---------- the signed log ---------- */
const DECISIONS = { not_affected: "Not affected", affected: "Real", deferred: "Upgrade waits for a person" };

function setUpLog(log) {
  const svg = $("#tree");
  const verdict = $("#verdict");
  const check = $("#check");
  const cheat = $("#cheat");
  const target = log.leaves.findIndex((entry) => readEntry(entry).predicate.decision === "affected");
  const honest = log.leaves[target];
  const leaves = [...log.leaves];
  let nodes = new Map();
  let cheated = false;
  let turn = 0;

  const items = leaves.map(() => $("#entries").appendChild(make("li")));
  const say = (text, tone = "") => {
    verdict.textContent = text;
    verdict.className = `verdict ${tone}`;
  };
  function drawEntries() {
    leaves.forEach((entry, index) => {
      const { finding, decision } = readEntry(entry).predicate;
      items[index].className = cheated && index === target ? "bad" : "";
      items[index].replaceChildren(make("b", { textContent: `${finding.package.name}, ${finding.id}` }), make("span", { textContent: DECISIONS[decision] ?? decision }), make("code", { textContent: `signature ${entry.signatures[0].sig.slice(0, 22)}...` }));
    });
  }
  const shape = (name, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  async function drawTree() {
    nodes = new Map();
    svg.replaceChildren();
    const tree = await buildTree(leaves);
    const depth = (node) => (node.children.length ? 1 + Math.max(...node.children.map(depth)) : 0);
    const place = (node, parent) => {
      const spots = node.children.map((child) => ({ child }));
      const x = node.children.length ? 0 : 66 + node.from * 131;
      const group = shape("g", {});
      const spot = { node, group, x, y: 420 - depth(node) * 96, parent };
      nodes.set(`${node.from}-${node.to}`, spot);
      const placed = spots.map(({ child }) => place(child, spot));
      if (placed.length) spot.x = (placed[0].x + placed[1].x) / 2;
      return spot;
    };
    place(tree, null);
    for (const { group, x, y, parent } of nodes.values()) {
      if (parent) {
        const middle = parent.y + 62;
        group.append(shape("line", { x1: x, y1: y - 24, x2: x, y2: middle }), shape("line", { x1: x, y1: middle, x2: parent.x, y2: middle }), shape("line", { x1: parent.x, y1: middle, x2: parent.x, y2: parent.y + 24 }));
      }
    }
    for (const { node, group, x, y } of nodes.values()) {
      const label = shape("text", { x, y: y + 6 });
      label.textContent = toHex(node.hash).slice(0, 8);
      group.append(shape("rect", { x: x - 56, y: y - 24, width: 112, height: 48, rx: 4 }), label);
      svg.append(group);
    }
  }
  const showRoot = () => {
    const holder = $(".tree-wrap");
    const root = nodes.get(`0-${leaves.length}`);
    holder.scrollLeft = (root.x / 1180) * svg.clientWidth - holder.clientWidth / 2;
  };
  const paint = (keys, tone) => keys.forEach((key) => nodes.get(key)?.group.setAttribute("class", tone));

  async function run() {
    turn += 1;
    const mine = turn;
    check.disabled = cheat.disabled = true;
    for (const { group } of nodes.values()) group.removeAttribute("class");
    say("Checking the signatures...");
    try {
      const result = await checkLog({ ...log, leaves }, async (index, ok) => {
        paint([`${index}-${index + 1}`], ok ? "good" : "bad");
        sound.play(ok ? "tick" : "buzz", ok ? 0.4 : 0.5, 1 + index * 0.05);
        await pause(150);
      });
      if (mine !== turn) return;
      const above = [...nodes.entries()].filter(([, { node }]) => node.children.length).sort(([, a], [, b]) => b.y - a.y);
      for (const [key, { node }] of above) {
        const broken = !result.ok && node.from <= target && target < node.to;
        paint([key], broken ? "bad" : "good");
        await pause(110);
      }
      if (result.ok) {
        say("Pass. All nine entries are signed, the tree head is signed, and the root matches.", "good");
        sound.play("chime", 0.5);
      } else {
        say("Fail. That entry was changed after it was signed, and the root no longer matches. The cover-up shows.", "bad");
        sound.play("tear", 0.7);
      }
    } catch (error) {
      console.info(error);
      say("This browser cannot check Ed25519 signatures yet. Try a current Chrome, Safari or Firefox.", "bad");
    }
    check.disabled = cheat.disabled = false;
  }
  check.addEventListener("click", () => start(run()));
  cheat.addEventListener("click", async () => {
    cheated = !cheated;
    leaves[target] = cheated ? tamper(honest, '"decision":"affected"', '"decision":"not_affected"') : honest;
    cheat.textContent = cheated ? "Put it back" : "Hide a real alert";
    drawEntries();
    await drawTree();
    sound.play("tear", 0.5);
    say(cheated ? "You changed one real alert to “not affected”. The signature is the old one. Now check the log." : "Back to the real log. Check it again.");
  });
  drawEntries();
  start(drawTree().then(showRoot));
}

/* ---------- small things ---------- */
function setUpPage() {
  const bar = $(".bar");
  const tone = () => {
    const box = $(".paper").getBoundingClientRect();
    const onPaper = box.top < 40 && box.bottom > 40;
    bar.classList.toggle("on-paper", onPaper);
    bar.classList.toggle("on-night", !onPaper && scrollY > 80);
  };
  addEventListener("scroll", tone, { passive: true });
  tone();
  const toggle = $(".sound");
  const label = () => {
    toggle.textContent = sound.isOn() ? "Sound on" : "Sound off";
    toggle.setAttribute("aria-pressed", String(sound.isOn()));
  };
  toggle.addEventListener("click", () => {
    sound.setSound(!sound.isOn());
    label();
    start(sound.wake());
  });
  label();
  const wake = () => start(sound.wake());
  addEventListener("pointerdown", wake, { passive: true });
  addEventListener("keydown", wake);
  $(".lamp").addEventListener("click", () => setLamp(!lampOn));
  $("#copy").addEventListener("click", async () => {
    const button = $("#copy");
    try {
      await navigator.clipboard.writeText($("#commands").textContent);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select it";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 1600);
  });
  $("#evidence").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  if (calm) return;
  const number = $("#count");
  const total = 8794658;
  const counter = { value: 0 };
  gsap.to(counter, { value: total, duration: 2.2, ease: "power2.out", scrollTrigger: { trigger: number, start: "top 82%", once: true }, onUpdate: () => { number.textContent = Math.round(counter.value).toLocaleString("en-US"); } });
  gsap.from(".hero h1 span", { yPercent: 40, opacity: 0, duration: 0.9, ease: "power3.out", stagger: 0.14 });
  gsap.from(".hero p, .hero .actions", { y: 16, opacity: 0, duration: 0.7, ease: "power3.out", delay: 0.35 });
  for (const title of all(".how h2, .paper h2, .film h2, .run h2")) gsap.from(title, { y: 46, opacity: 0, duration: 0.8, ease: "power3.out", scrollTrigger: { trigger: title, start: "top 88%", once: true } });
  gsap.from(".chat", { y: 120, rotation: 5, opacity: 0, duration: 0.9, ease: "power3.out", scrollTrigger: { trigger: ".chat", start: "top 88%", once: true, onEnter: () => sound.play("birds", 0.35) } });
  gsap.from(".film video", { scale: 0.86, duration: 1, ease: "none", scrollTrigger: { trigger: ".film video", start: "top 100%", end: "top 40%", scrub: true } });
}

setUpPage();
setUpSteps();
setUpPlug();
start(startWorld());
const response = await fetch("/data.json");
const data = await response.json();
setUpAlerts(data.alerts);
setUpBot(data);
setUpLog(data.log);
ScrollTrigger.refresh();
