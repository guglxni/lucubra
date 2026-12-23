/** Small sound effects, made with ElevenLabs. Nothing plays before the visitor clicks something. */
const NAMES = ["match", "lampoff", "tear", "wax", "unplug", "slide", "peg", "nightloop", "buzz", "chime", "tick", "powerup", "birds", "paper", "page"];
const STORE = "lucubra-sound";
let context;
let master;
let ambience;
let wantsNight = true;
const buffers = new Map();

function readChoice() {
  try {
    return localStorage.getItem(STORE) !== "off";
  } catch {
    return true;
  }
}
let on = readChoice();

export const isOn = () => on;

async function load(name) {
  const response = await fetch(`/sfx/${name}.mp3`);
  if (!response.ok) return;
  buffers.set(name, await context.decodeAudioData(await response.arrayBuffer()));
}

/** Call from a click or key press: browsers only allow sound after one. */
export async function wake() {
  if (!on) return;
  if (!context) {
    context = new AudioContext();
    master = context.createGain();
    master.connect(context.destination);
    await Promise.allSettled(NAMES.map(load));
    startAmbience();
  }
  if (context.state === "suspended") await context.resume();
}

function startAmbience() {
  const buffer = buffers.get("nightloop");
  if (!buffer || ambience) return;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  ambience = context.createGain();
  ambience.gain.value = 0;
  source.connect(ambience).connect(master);
  source.start();
  setNight(wantsNight);
}

export function setNight(night) {
  wantsNight = night;
  if (ambience) ambience.gain.setTargetAtTime(night ? 0.16 : 0, context.currentTime, 0.8);
}

export function play(name, volume = 0.5, rate = 1) {
  const buffer = buffers.get(name);
  if (!on || !buffer || document.hidden) return;
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  gain.gain.value = volume;
  source.connect(gain).connect(master);
  source.start();
}

export function setSound(next) {
  on = next;
  try {
    localStorage.setItem(STORE, on ? "on" : "off");
  } catch {
    // Private windows may refuse storage. The choice then lasts for this visit.
  }
  if (master) master.gain.setTargetAtTime(on ? 1 : 0, context.currentTime, 0.05);
}

document.addEventListener("visibilitychange", () => {
  if (!context) return;
  const change = document.hidden ? context.suspend() : on && context.resume();
  Promise.resolve(change).catch((error) => console.error("Lucubra site:", error));
});
