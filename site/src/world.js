/**
 * The attic desk from the film, live. One scene sits behind the whole page:
 * scrolling moves the camera from 1 AM to morning.
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, CanvasTexture, DirectionalLight, DoubleSide, Group, HemisphereLight, MathUtils, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, PMREMGenerator, PointLight, Points, PointsMaterial, Raycaster, Scene, ShaderMaterial,
  SphereGeometry, SpotLight, Sprite, SpriteMaterial, Vector2, Vector3, WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const PALETTE = {
  paper: ["#efe6d0", 0.85], ink: ["#17233b", 0.8], red: ["#b8432a", 0.7], amber: ["#d99518", 0.6], desk: ["#6b4426", 0.5], wall: ["#2b3857", 0.95],
  frame: ["#4a352a", 0.6], brass: ["#c08a3a", 0.3, 1], darkm: ["#1c1d24", 0.35, 0.5], skin: ["#e2b98c", 0.5], eye: ["#0d0c10", 0.12], blush: ["#d98468", 0.8],
  navy: ["#2b4a7d", 0.5], brick: ["#b4482c", 0.5], sage: ["#7f9f68", 0.5], mustard: ["#cf9424", 0.5], plum: ["#6d4767", 0.5], teal: ["#3f7d7b", 0.5],
  cream: ["#e9dcc0", 0.6], wool: ["#e9dcc0", 0.95], thread: ["#c03a22", 0.75], lens: ["#cfe3ff", 0.05],
};
const CREW = [
  ["Scout", "finds the alerts"], ["Tracer", "maps every path through the code"], ["Prober", "fires requests at the app"],
  ["Tirion", "tries to prove the others wrong"], ["Auditor", "signs the evidence"], ["Reporter", "writes the morning page"],
];
/** Positions are in Blender's axes, as in the film: x right, y away, z up. */
const at = (x, y, z) => new Vector3(x, z, -y);
const SHOTS = {
  hero: { from: at(-0.6, -12.9, 2.9), to: at(-0.1, 0, 2.55), width: 10.4, day: 0 },
  alerts: { from: at(0.3, -11.6, 8.8), to: at(0.3, -3.9, 0), width: 9, day: 0, drop: -0.12 },
  how: { from: at(-1.6, -11, 3.6), to: at(-1.2, 0, 3.3), width: 9, day: 0 },
  plug: { from: at(-2.3, -9.6, 2.1), to: at(-3.1, 0, 1.75), width: 4.6, day: 0, shift: 0.27, drop: -0.24 },
  phone: { from: at(2.2, -9.6, 2.5), to: at(2.3, 0, 2.35), width: 5.4, day: 1, shift: 0.05 },
  end: { from: at(-0.2, -12.4, 3), to: at(-0.1, 0, 2.6), width: 10.4, day: 1, drop: 0.02, lift: 0.1 },
};
const ease = (x) => x * x * x * (x * (6 * x - 15) + 10);
const clamp01 = (x) => MathUtils.clamp(x, 0, 1);
const arrive = (x) => 1 - (1 - clamp01(x)) ** 3;

function makeMaterials() {
  const materials = new Map();
  for (const [name, [color, roughness, metalness = 0]] of Object.entries(PALETTE)) {
    materials.set(name, new MeshStandardMaterial({ name, color, roughness, metalness }));
  }
  const lens = materials.get("lens");
  lens.transparent = true;
  lens.opacity = 0.14;
  addWoodGrain(materials.get("desk"));
  return materials;
}

function addWoodGrain(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWood;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWood = (modelMatrix * vec4(position, 1.)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWood;
float woodHash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
float woodNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(woodHash(i), woodHash(i + vec2(1, 0)), f.x), mix(woodHash(i + vec2(0, 1)), woodHash(i + vec2(1, 1)), f.x), f.y); }
float wood(vec2 p){ return woodNoise(p) * .5 + woodNoise(p * vec2(2.1, 2.3)) * .3 + woodNoise(p * vec2(4.3, 5.1)) * .2; }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float grain = wood(vec2(vWood.x * .55, vWood.z * 8.));
diffuseColor.rgb *= mix(.34, 1.12, smoothstep(.28, .72, grain));`);
  };
}

function skyMaterial() {
  return new ShaderMaterial({
    side: DoubleSide,
    uniforms: { day: { value: 0 } },
    vertexShader: "varying float vHeight; void main(){ vHeight = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `uniform float day; varying float vHeight;
void main(){ float h = smoothstep(-3., 6., vHeight);
  vec3 night = mix(vec3(.028, .07, .24), vec3(.006, .016, .06), h), morning = mix(vec3(1., .58, .3), vec3(.42, .64, .86), h);
  gl_FragColor = vec4(mix(night, morning, day), 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}

function glowSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const draw = canvas.getContext("2d");
  const fill = draw.createRadialGradient(64, 64, 0, 64, 64, 64);
  fill.addColorStop(0, "rgba(255,214,140,1)");
  fill.addColorStop(0.18, "rgba(255,170,80,.42)");
  fill.addColorStop(1, "rgba(255,120,30,0)");
  draw.fillStyle = fill;
  draw.fillRect(0, 0, 128, 128);
  return new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), blending: AdditiveBlending, depthWrite: false, transparent: true }));
}

/** Dust in the lamplight: it drifts up slowly and wraps around. */
function makeDust(count) {
  const points = new BufferAttribute(new Float32Array(count * 3), 3);
  for (let index = 0; index < count; index += 1) {
    const spread = (step) => (index * step) % 1;
    points.setXYZ(index, -6 + 12 * spread(0.618), 6 * spread(0.7549), -1 + 6 * spread(0.5698));
  }
  const geometry = new BufferGeometry().setAttribute("position", points);
  const dust = new Points(geometry, new PointsMaterial({ color: "#ffd9a0", size: 0.035, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending }));
  dust.frustumCulled = false;
  dust.userData.home = points.array.slice();
  return dust;
}

function driftDust(dust, t, light) {
  const { position } = dust.geometry.attributes;
  const { home } = dust.userData;
  for (let index = 0; index < position.count; index += 1) {
    const x = home[index * 3] + 0.3 * Math.sin(t * 0.21 + index);
    const y = (home[index * 3 + 1] + t * (0.05 + (index % 5) * 0.012)) % 6;
    position.setXYZ(index, x, y, home[index * 3 + 2]);
  }
  position.needsUpdate = true;
  dust.material.opacity = 0.55 * light;
}

/** A soft room for the brass to reflect. */
function environment(renderer) {
  const room = new Scene();
  room.background = new Color("#0a0f1e");
  const add = (color, power, position, size) => {
    const mesh = new Mesh(new SphereGeometry(size, 16, 12), new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power) }));
    mesh.position.copy(position);
    room.add(mesh);
  };
  add("#ffb066", 9, new Vector3(-5, 4, 5), 1.6);
  add("#8fb0ff", 5, new Vector3(6, 6, -4), 1.8);
  const generator = new PMREMGenerator(renderer);
  const texture = generator.fromScene(room, 0.05).texture;
  generator.dispose();
  return texture;
}

/** Merges everything below `root` that never moves on its own into one mesh per material. */
function flatten(root, keep) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const groups = new Map();
  const visit = (node) => {
    if (node !== root && keep.has(node)) return;
    if (node.isMesh) {
      const geometry = node.geometry.clone();
      for (const name of Object.keys(geometry.attributes)) if (name !== "position" && name !== "normal") geometry.deleteAttribute(name);
      geometry.applyMatrix4(inverse.clone().multiply(node.matrixWorld));
      const list = groups.get(node.material) ?? [];
      list.push(geometry);
      groups.set(node.material, list);
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  const remove = (node) => {
    for (const child of [...node.children]) {
      if (keep.has(child)) root.attach(child);
      else remove(child);
    }
    if (node !== root) node.removeFromParent();
  };
  remove(root);
  for (const [material, list] of groups) {
    const mesh = new Mesh(mergeGeometries(list), material);
    mesh.receiveShadow = true;
    mesh.castShadow = !["wall", "sky", "town", "townw", "star", "moon", "lens"].includes(material.name);
    root.add(mesh);
  }
}

export async function createWorld(canvas, { calm, onPoke }) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  const small = matchMedia("(max-width: 760px)").matches;
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 1.75));

  const scene = new Scene();
  scene.background = new Color("#0b0e14");
  scene.environment = environment(renderer);
  scene.environmentIntensity = 0.25;
  const camera = new PerspectiveCamera(28, 1, 0.5, 60);

  const { scene: model } = await new GLTFLoader().loadAsync("/assets/desk.glb");
  const materials = makeMaterials();
  const sky = skyMaterial();
  const star = new MeshBasicMaterial({ name: "star", color: "#dfe8ff", transparent: true });
  const moon = new MeshBasicMaterial({ name: "moon", color: "#fff0cf", transparent: true });
  const town = new MeshBasicMaterial({ name: "town", color: "#060a18" });
  const windows = new MeshBasicMaterial({ name: "townw", color: "#ffb14d", transparent: true });
  const special = { sky, star, moon, town, townw: windows };
  const glass = new MeshStandardMaterial({ name: "glass", color: "#ffffff", roughness: 0.04, transparent: true, opacity: 0.09, depthWrite: false, side: DoubleSide });
  const flameOuter = new MeshBasicMaterial({ name: "flame", color: "#ff8a1c", transparent: true, opacity: 0.88, toneMapped: false });
  const flameInner = new MeshBasicMaterial({ name: "core", color: "#fff0b8", toneMapped: false });
  model.traverse((node) => {
    if (!node.isMesh) return;
    const name = node.material.name.replace(/[.\d]+$/, "");
    node.material = materials.get(name) ?? special[name] ?? { glass, flame: flameOuter, core: flameInner }[name] ?? materials.get("cream");
  });
  const find = (name) => model.getObjectByName(name);

  const flame = new Group();
  const flames = [find("flame"), find("fcore")];
  const chimney = find("chimney");
  const letters = Array.from({ length: 7 }, (_, index) => find(`L${index}`));
  const hands = [find("hh"), find("mm"), find("hs")];
  const dolls = CREW.map(([name, job], index) => {
    const root = find(name);
    const body = find(`${name}_b`);
    const head = find(`${name}_h`);
    const eyes = [find(`${name}_eye0`), find(`${name}_eye1`)];
    return { name, job, index, root, body, head, eyes, home: root.position.clone(), hop: 1, turn: 0, nod: 0, seed: index * 1.7, scale: root.scale.x };
  });
  for (const doll of dolls) {
    flatten(doll.head, new Set(doll.eyes));
    flatten(doll.body, new Set([doll.head]));
  }
  for (const letter of letters) flatten(letter, new Set());
  flatten(model, new Set([...dolls.map((doll) => doll.root), ...letters, ...hands, ...flames, chimney]));
  scene.add(model);
  model.updateMatrixWorld(true);

  const lampAt = flames[0].getWorldPosition(new Vector3()).add(new Vector3(0, 0.3, 0));
  const lamp = new PointLight("#ff9d45", 0, 0, 1.7);
  const lampBeam = new SpotLight("#ffa552", 0, 0, 1.15, 0.5, 1.5);
  lampBeam.position.copy(lampAt);
  lampBeam.target.position.set(1.4, 0.4, 0.6);
  lampBeam.castShadow = true;
  lampBeam.shadow.mapSize.setScalar(2048);
  lampBeam.shadow.radius = 5;
  lampBeam.shadow.bias = -0.0006;
  lampBeam.shadow.normalBias = 0.03;
  const bounce = new DirectionalLight("#ffb872", 0);
  bounce.position.set(-2, 5, 9);
  const moonlight = new SpotLight("#7f9fe0", 0, 0, 0.62, 0.6, 1.2);
  moonlight.position.copy(at(7.6, 9.5, 9.8));
  moonlight.target.position.copy(at(-0.5, -2.4, 0));
  moonlight.castShadow = true;
  moonlight.shadow.mapSize.setScalar(small ? 2048 : 4096);
  moonlight.shadow.camera.near = 6;
  moonlight.shadow.radius = 7;
  moonlight.shadow.bias = -0.0006;
  moonlight.shadow.normalBias = 0.03;
  const fill = new HemisphereLight("#6d8bd0", "#24150c", 0);
  const glow = glowSprite();
  glow.position.copy(lampAt);
  scene.add(lamp, lampBeam, lampBeam.target, bounce, moonlight, moonlight.target, fill, glow, flame);

  const dust = makeDust(small ? 60 : 130);
  scene.add(dust);

  const state = { lampOn: 0, lampGoal: 0, wild: 0, day: 0, sleep: 0, intro: calm ? 9 : 0, blackout: 0, blackoutGoal: 0 };
  const pointer = new Vector2(0, 0);
  const pointerGoal = new Vector2(0, 0);
  let path = { a: "hero", b: "hero", mix: 0 };
  const eye = new Vector3();
  const target = new Vector3();
  const wall = materials.get("wall");
  const nightWall = wall.color.clone();
  const dayWall = new Color("#a8796a");
  const nightTown = new Color("#060a18");
  const dayTown = new Color("#6c5a68");
  const moonColor = new Color("#7f9fe0");
  const sunColor = new Color("#ffc48a");

  function placeCamera() {
    const a = SHOTS[path.a];
    const b = SHOTS[path.b];
    const u = path.mix;
    const { width, height } = renderer.domElement;
    const aspect = width / height;
    const tall = clamp01((1.05 - aspect) / 0.45);
    camera.fov = MathUtils.lerp(28.4, 36, tall);
    eye.lerpVectors(a.from, b.from, u);
    target.lerpVectors(a.to, b.to, u);
    const need = MathUtils.lerp(a.width, b.width, u) * MathUtils.lerp(1, 0.86, tall);
    const distance = need / 2 / (Math.tan(MathUtils.degToRad(camera.fov / 2)) * aspect);
    const direction = eye.clone().sub(target);
    direction.setLength(Math.max(direction.length(), distance));
    camera.position.copy(target).add(direction);
    if (!calm) camera.position.add(new Vector3(pointer.x * 0.45, pointer.y * -0.18, 0));
    camera.aspect = aspect;
    const shift = aspect > 1.1 ? MathUtils.lerp(a.shift ?? 0, b.shift ?? 0, u) : 0;
    const lift = (1 - tall) * MathUtils.lerp(a.lift ?? 0, b.lift ?? 0, u);
    const drop = tall * MathUtils.lerp(a.drop ?? 0.2, b.drop ?? 0.2, u);
    camera.setViewOffset(width, height, shift * width, (lift - drop) * height, width, height);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
  }

  const wobble = (t, seed = 0) => (Math.sin(t * 2.1 + seed) + Math.sin(t * 3.7 + seed * 1.7) * 0.6 + Math.sin(t * 7.3 + seed * 2.9) * 0.35) / 1.95;

  function lightRoom(t) {
    const day = state.day;
    const flicker = calm ? 1 : 1 + 0.06 * wobble(t * 3) + state.wild * 0.3 * wobble(t * 9);
    const lit = state.lampOn * (1 - day * 0.9);
    const on = lit * flicker;
    wall.color.lerpColors(nightWall, dayWall, day);
    lamp.position.set(lampAt.x + 0.02 * wobble(t * 4, 2), lampAt.y, lampAt.z + 0.02 * wobble(t * 4, 5));
    lamp.intensity = 34 * on;
    lampBeam.intensity = 70 * on;
    bounce.intensity = 0.55 * on;
    const dim = 1 - state.blackout * 0.45;
    moonlight.color.lerpColors(moonColor, sunColor, day);
    moonlight.intensity = MathUtils.lerp(170, 2100, day) * dim;
    fill.intensity = MathUtils.lerp(0.5, 3.1, day) * dim;
    fill.color.set("#6d8bd0").lerp(new Color("#ffe9cf"), day);
    renderer.toneMappingExposure = MathUtils.lerp(0.92, 1.12, day);
    scene.environmentIntensity = MathUtils.lerp(0.2 + 0.25 * state.lampOn, 0.7, day);
    sky.uniforms.day.value = day;
    star.opacity = (1 - day) ** 3;
    moon.opacity = 1 - clamp01(day * 1.6);
    town.color.lerpColors(nightTown, dayTown, day);
    windows.opacity = 1 - day;
    const size = Math.max(lit, 0.001);
    for (const mesh of flames) {
      mesh.visible = lit > 0.12;
      mesh.scale.set(size * (1 + 0.06 * wobble(t * 8, 1)), size * (1 + 0.13 * wobble(t * 6, 3)), size);
      mesh.rotation.z = calm ? 0 : 0.08 * wobble(t * 5, 7);
    }
    glow.material.opacity = 0.62 * on;
    glow.scale.setScalar(3.4 + 0.2 * wobble(t * 5));
  }

  function moveCrew(t, dt) {
    const intro = state.intro;
    letters.forEach((letter, index) => {
      const q = clamp01((intro - 0.55 - index * 0.07) / 0.75);
      letter.rotation.x = MathUtils.lerp(-Math.PI / 2, 0, arrive(q)) + 0.05 * Math.sin(q * 9) * (1 - q);
    });
    for (const doll of dolls) {
      const q = clamp01((intro - 1 - doll.index * 0.16) / 1.15);
      const side = doll.home.x > 0 ? 8 : -8;
      doll.root.position.x = doll.home.x + side * (1 - ease(q));
      doll.root.rotation.y = (side < 0 ? 1.2 : -1.2) * (1 - arrive((intro - 1.9 - doll.index * 0.16) / 0.4));
      if (doll.hop < 1) doll.hop = Math.min(1, doll.hop + dt / 0.42);
      const walk = q > 0 && q < 1 ? Math.abs(Math.sin(q * 4 * Math.PI)) : 0;
      const jump = Math.sin(doll.hop * Math.PI);
      const squash = doll.hop < 1 ? 0.12 * Math.cos(doll.hop * Math.PI * 2) * (1 - doll.hop) : 0;
      doll.root.position.y = doll.home.y + (0.17 * walk + 0.55 * jump) * doll.scale;
      const breathe = calm ? 0 : 0.012 * Math.sin(t * 2.4 + doll.seed);
      doll.body.scale.set(1 + squash * 0.5 - breathe / 2, 1 - squash + breathe, 1 + squash * 0.5 - breathe / 2);
      const sleep = state.sleep;
      const look = clamp01(1 - sleep);
      const wantTurn = MathUtils.clamp(pointer.x * 1.1 - doll.home.x * 0.13, -0.75, 0.75) * look;
      const wantNod = (-pointer.y * 0.16) * look + sleep * 0.38;
      const pace = 1 - Math.exp(-dt * (4 + doll.index * 0.7));
      doll.turn += (wantTurn - doll.turn) * pace;
      doll.nod += (wantNod - doll.nod) * pace;
      doll.head.rotation.set(doll.nod, doll.turn, -sleep * 0.2);
      const blink = sleep > 0.5 || (t * 0.37 + doll.seed) % 1 < 0.035;
      for (const lid of doll.eyes) lid.scale.y = blink ? 0.12 : 1.25;
    }
    const hour = 1 + 6 * state.day;
    hands[0].rotation.y = (-hour / 12) * Math.PI * 2;
    hands[1].rotation.y = -(hour % 1) * Math.PI * 2;
    hands[2].rotation.y = (-(Math.floor(t) + arrive((t % 1) / 0.16)) / 60) * Math.PI * 2;
  }

  let last = performance.now();
  let clock = 0.5;
  let running = false;
  let frame = 0;
  function draw(now) {
    // With reduced motion there is no loop: each redraw jumps straight to its final state.
    const dt = calm ? 2 : Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!calm) clock += dt;
    state.intro += dt;
    if (!calm && state.intro > 0.35 && state.intro - dt <= 0.35) state.lampGoal = 1;
    state.lampOn += (state.lampGoal - state.lampOn) * (1 - Math.exp(-dt * (state.lampGoal ? 5 : 14)));
    state.wild += (0 - state.wild) * (1 - Math.exp(-dt * 2.4));
    state.blackout += (state.blackoutGoal - state.blackout) * (1 - Math.exp(-dt * 9));
    pointer.lerp(pointerGoal, 1 - Math.exp(-dt * 5));
    const goal = MathUtils.lerp(SHOTS[path.a].day, SHOTS[path.b].day, path.mix);
    state.day += (goal - state.day) * (1 - Math.exp(-dt * 6));
    let sleepy = 0;
    if (path.b === "end") sleepy = path.mix;
    if (path.a === "end") sleepy = 1;
    state.sleep += (sleepy - state.sleep) * (1 - Math.exp(-dt * 3));
    lightRoom(clock);
    driftDust(dust, clock, Math.max(state.lampOn * 0.75, state.day));
    moveCrew(clock, dt);
    placeCamera();
    renderer.render(scene, camera);
    if (running) frame = requestAnimationFrame(draw);
  }

  const redraw = () => {
    if (calm) draw(performance.now());
  };

  const raycaster = new Raycaster();
  function pick(clientX, clientY) {
    raycaster.setFromCamera(new Vector2((clientX / innerWidth) * 2 - 1, 1 - (clientY / canvas.clientHeight) * 2), camera);
    const hit = raycaster.intersectObjects([...dolls.map((doll) => doll.root), chimney], true)[0];
    if (!hit) return null;
    if (hit.object === chimney) return { lamp: true };
    return { doll: dolls.find((doll) => {
      let node = hit.object;
      while (node && node !== doll.root) node = node.parent;
      return Boolean(node);
    }) };
  }
  function resize() {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    redraw();
  }
  new ResizeObserver(resize).observe(canvas);

  return {
    crew: CREW,
    point(x, y) {
      pointerGoal.set((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2);
    },
    pick,
    poke(name) {
      const doll = dolls.find((item) => item.name === name);
      if (!doll || doll.hop < 1) return;
      doll.hop = 0;
      const place = doll.head.getWorldPosition(new Vector3()).add(new Vector3(0, 0.55, 0)).project(camera);
      onPoke(doll, ((place.x + 1) / 2) * innerWidth, ((1 - place.y) / 2) * canvas.clientHeight);
    },
    setLamp(on) {
      state.lampGoal = on ? 1 : 0;
      if (on && !calm) state.wild = 1;
      redraw();
    },
    setBlackout(on) {
      state.blackoutGoal = on ? 1 : 0;
      redraw();
    },
    setPath(next) {
      path = next;
      redraw();
    },
    run(on) {
      if (on === running) return;
      running = on;
      cancelAnimationFrame(frame);
      if (on) {
        last = performance.now();
        frame = requestAnimationFrame(draw);
      }
    },
  };
}
