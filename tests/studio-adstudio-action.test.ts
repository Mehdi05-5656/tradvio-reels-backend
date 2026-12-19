// One Take, the Bloom test's fixes (owner, Dec 18 2026): another brand asked for as a style; a rider faster than a
// sprint; a person in ACTION whose product waits where the action ends; nothing pinned to clothes; nothing opened by
// itself; the product's size against a hand; a size no product of its kind can be. No model, engine or database.
import test from "node:test";
import assert from "node:assert/strict";
import { AD_WRITER, adOutlineFrom, adPathFrom, openedByItself, pinnedProduct, RIDES, screenAdText, styleNote, styleOnly, type AdBrief } from "../src/studio-adstudio.js";
import { cleanSpecs, scaleWords, sizeDoubted, sizeSense, specsWords, withSense } from "../src/studio-adstudio-specs.js";
import { CAST } from "../src/studio-cast.js";

const P = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", who = CAST[0];
const brief = (o: Partial<AdBrief> = {}): AdBrief => ({ format: "one_take", guided: true, seconds: 10, shape: "16:9", look: "fpv", voice_over: false, brand: { name: "Bloom", line: "" },
  idea: "She skates down the empty street to the ledge and drinks from the bottle", people: [{ id: who.id, name: who.name, describe: who.look }], products: [{ id: P, name: "the green bottle", facts: "drinkware" }], ...o });

test("another brand asked for as a STYLE is the style itself: the director never sees its name, the person is told; showing it is still refused", () => {
  for (const [idea, want] of [
    ["An insane RED BULL style commercial for Bloom", /An insane high-octane extreme-sports-style commercial for Bloom/],
    ["Red Bull-style extreme sports commercial", /^high-octane extreme-sports-style extreme sports commercial$/],
    ["make it in the style of a Nike ad", /make it in a bold, gritty athletic style/],
    ["just like the Apple commercials", /^like a minimal, premium product ad$/],
    ["Gucci vibes, slow pans", /lavish high-fashion-style, slow pans/],
  ] as const) { const r = styleOnly(idea, "Bloom"); assert.match(r.text, want, idea); assert.equal(screenAdText(r.text, "Bloom"), null, idea); assert.equal(r.styles.length, 1); }
  assert.deepEqual(styleOnly("Red Bull-style", "Bloom").styles, ["red bull"]); assert.equal(styleNote(["red bull"]), "You asked for the style of Red Bull: the film is made in that style and never shows that brand.");
  const shown = styleOnly("she drinks it next to a Red Bull can", "Bloom"); assert.deepEqual(shown.styles, []); assert.match(screenAdText(shown.text, "Bloom")!, /your own brand only/);
  assert.deepEqual(styleOnly("a Nike-style ad", "Nike").styles, [], "a brand's own name is never rewritten"); assert.equal(styleOnly("a calm morning", "Bloom").text, "a calm morning");
});

test("the director is told how bodies, hands and products really behave; in action the product waits where it ends", () => {
  const w = AD_WRITER(brief());
  for (const re of [/REAL BODIES\. Write every movement the way that body really does it/, /A skater builds speed by pushing off the ground with the back foot, two or three long pushes/, /picks the board up by stepping on the tail so the nose pops up into the hand/, /Nobody glides without pushing, floats, stops dead, or has a thing jump into their hand/,
    /HANDS DO IT\. Nothing happens to the product by itself/, /it never happens only as a sound, off screen, or between two beats/, /WHERE IT WAITS\. The product is only ever where a real person keeps it/, /nothing is ever tucked, clipped, strapped, buckled or pressed against clothes/,
    /a skater rolling 4 to 8 metres a second and bombing a hill up to 12/, /`action` when a person does something that needs their body and hands/, /WHEN A PERSON IS IN ACTION\. They do the action for real/, /it WAITS standing where they left it, at the spot where the action ends/,
    /the sounds of what they do come first, in the order they happen/, /\(When a person is in ACTION, it is in sight from the beat they head for it instead, as said above\.\)/,
    /THE RIGHT WAY ROUND\. Things face the way people really use them/, /the drinking opening is on the far side of the top, toward the person, so the ring of a can's tab points at the camera/, /never losing them: they are in the frame in every second of the action/, /Their board, bike or gear never moves without them/, /a small closed-mouth smile \(never a wide-open mouth/, /TRUE SIZE\. When a person holds the product, it is seen at its real size against them/, /the camera 0\.9 to 1\.4 metres from them \(TRUE SIZE\)/]) assert.match(w, re);
  assert.match(AD_WRITER({ ...brief(), format: "launch_film", guided: false, seconds: 30 }), /REAL BODIES[\s\S]*HANDS DO IT[\s\S]*WHERE IT WAITS/, "every film gets the body rules");
});

test("checks: a rider may go faster than a sprint; the product pinned to clothes; a product opened with no hand seen", () => {
  for (const t of ["he bombs the hill on his skateboard", "she rides her bike down the lane", "the skater pushes off", "snowboarding down the run"]) assert.ok(RIDES.test(t), t);
  for (const t of ["she walks to the post", "he jogs up the stairs", "the skin glows"]) assert.ok(!RIDES.test(t), t);
  for (const t of ["the Bloom can held against the outside of his khaki cargo pocket", "the bottle clipped to her belt", "he pulls the can from his cargo pocket", "tucked into her waistband"]) assert.ok(pinnedProduct(t), t);
  for (const t of ["the can waits on the ledge beside his backpack", "he picks the can up from the bench", "she holds the bottle at chest height"]) assert.equal(pinnedProduct(t), "", t);
  assert.equal(openedByItself([{ products: [P], action: "the can cracks open with a hiss" }]), 0);
  assert.equal(openedByItself([{ products: [P], action: "his right index finger hooks the ring-pull and cracks it open" }]), -1);
  assert.equal(openedByItself([{ products: [P], action: "she twists off the cream lid" }]), -1); assert.equal(openedByItself([{ products: [], action: "the door cracks open" }]), -1);
  assert.equal(openedByItself([{ products: [P], action: "he raises it and takes a long drink, head back" }]), -1, "drinking is not opening");
  const cams = (z: number) => ({ pos: [0, 1, z], look: [0, 1, z - 4], fov: 50 });
  const run = (action: string) => adPathFrom([{ camera: cams(6), people: [{ id: who.id, at: [0, 2] }] }, { camera: cams(1), people: [] }], [{ seconds: 3, action }, { seconds: 3, action: "she stops" }],
    { start: cams(36), end: cams(1), startPeople: [{ id: who.id, at: [0, 32] }], end_people: [{ id: who.id, at: [0, 0] }], people: new Set([who.id]) });
  assert.equal(run("she skates down the street at full speed").length, 2, "10 m/s on a board"); assert.throws(() => run("she runs down the street"), /nobody moves faster than a sprint/);
  assert.throws(() => adPathFrom([{ camera: cams(6), people: [{ id: who.id, at: [0, -20] }] }, { camera: cams(1), people: [] }], [{ seconds: 3, action: "she skates" }, { seconds: 3, action: "x" }], { start: cams(36), end: cams(1), startPeople: [{ id: who.id, at: [0, 32] }], end_people: [], people: new Set([who.id]) }), /even downhill nobody rides faster than about 12 m\/s/);
});

// a person in action: she skates 30 m in 3 s, stops at the ledge where the bottle waits, picks it up, opens it, drinks
const SET = { ground: { size: [80, 80] }, light: "late sun", parts: [{ kind: "block", label: "street", at: [0, 0, 15], size: [8, 0.02, 40] }, { kind: "block", label: "ledge", at: [0, 0, -2], size: [1.6, 0.5, 0.45] },
  { kind: "block", label: "backpack", at: [0.5, 0.5, -2], size: [0.3, 0.4, 0.2] }, { kind: "cylinder", label: "product", at: [0, 0.5, -2], size: [0.07, 0.24, 0.07] }],
  people: [{ id: who.id, name: who.name, at: [0, 32] }], cameras: [{ id: "start", name: "low behind", pos: [0, 1, 36], look: [0, 1, 32], fov: 50 }, { id: "end", name: "on her", pos: [0.5, 1.45, -0.4], look: [0.3, 1.4, -1.6], fov: 45 }] };
const beat = (seconds: number, action: string, products: string[] = [P]) => ({ seconds, camera: "mid", cast: [who.id], products, action, narration: "" });
const ACTION = { title: "Last Push", logline: "A run to the ledge.", plot: { hook: "full speed", build: "the street", turn: "the stop", payoff: "the drink" }, products: [{ id: P, look: "a slim matte green bottle with a cream lid, as tall as a hand" }],
  places: [{ id: "st", name: "the street", describe: "an empty downtown street in late sun ending at a stone ledge", set: SET }],
  scenes: [{ place_id: "st", summary: "the shot", shots: [beat(3, "the camera chases her low as she skates down the empty street, pushing off twice with her back foot, then crouching", []),
    beat(3, "she drags her foot to slow, steps off at the ledge and picks the green bottle up from beside her backpack with her right hand"),
    beat(4, "her left hand holds the green bottle, her right hand twists off the cream lid; she drinks, head back, then a breath out, label to the camera")] }],
  titles: { open: "", end_line: "" },
  one_take: { end_people: [{ id: who.id, at: [0.4, -1.5] }], path: [{ camera: { pos: [0, 1, 6], look: [0, 1, 2], fov: 50 }, people: [{ id: who.id, at: [0, 2] }] }, { camera: { pos: [1.2, 1.4, 0.2], look: [0, 1, -2], fov: 50 }, people: [{ id: who.id, at: [0.4, -1.4] }] }, { camera: { pos: [0.5, 1.45, -0.4], look: [0.3, 1.4, -1.6], fov: 45 }, people: [] }],
    direction: { lead: "action", where: "the bottom of a steep empty downtown street in late afternoon sun, ending at a stone ledge", around: "Empty on purpose: a closed street, long shadows, a pigeon on a lamp post", extras: [],
      sounds: ["wheels roaring on asphalt", "her foot dragging to slow", "the lid twisting off"], bed: "empty city street, light wind, distant traffic hum, pigeons", acting: "She slows her breathing, wipes her brow with her wrist, then a small grin after the drink", filled: [], hush: { beat: 0, seen: "", kind: "other" } } } };
const copy = () => JSON.parse(JSON.stringify(ACTION));

test("a person in action: the product comes in late and waits within reach of where they stop; the checks hold", () => {
  const o = adOutlineFrom(copy(), brief());
  assert.equal(o.one_take!.direction!.lead, "action"); assert.equal(o.scenes[0].shots[0].products.length, 0, "not in sight while she skates");
  const far = copy(); far.places[0].set.parts[3].at = [6, 0.5, -2]; assert.throws(() => adOutlineFrom(far, brief()), /waits 5\.6 m from where .* stops: .* within arm's reach/);
  const late = copy(); late.scenes[0].shots[1].products = []; assert.throws(() => adOutlineFrom(late, brief()), /in the last two beats at least/);
  const pinned = copy(); pinned.scenes[0].shots[0].products = [P]; pinned.scenes[0].shots[0].action = "she skates with the green bottle clipped to her belt"; assert.throws(() => adOutlineFrom(pinned, brief()), /clipped to her belt.*WHERE IT WAITS/);
  const self = copy(); self.scenes[0].shots[2].action = "the lid comes off with a pop and she drinks, label to the camera"; assert.throws(() => adOutlineFrom(self, brief()), /in beat 3 the product is opened but no hand is seen doing it/);
  const asPerson = copy(); asPerson.one_take.direction.lead = "person"; assert.throws(() => adOutlineFrom(asPerson, brief()), /not in sight when the shot begins|keep them in one spot/, "a person who leads keeps the old rules");
  assert.equal(adOutlineFrom(far, brief(), { opened: "note" }).one_take!.direction!.lead, "action", "the last answer is taken as it is");
  // a beat over the limit is asked again, never cut silently (its last sentence is often what happens last); the last answer is cut
  const wordy = copy(); wordy.scenes[0].shots[2].action = "Jun, slim, in a black beanie and an olive tee and khaki cargo pants and black and white shoes, stands by the ledge. ".repeat(4) + "Her left hand holds the green bottle, her right hand twists off the cream lid; she drinks, a breath out.";
  assert.throws(() => adOutlineFrom(wordy, brief()), /beat 3's `action` is longer than 500 characters, so its end would be cut off/); assert.ok(adOutlineFrom(wordy, brief(), { opened: "note" }).scenes[0].shots[2].action.length <= 500);
  assert.match(AD_WRITER(brief()), /in at most 460 characters: the camera first, then every action in the order it happens/);
  // the payoff at true size: an end camera pushed onto the held product is asked again
  const near = copy(); near.places[0].set.cameras[1].pos = [0.4, 1.45, -1.2]; near.one_take.path[2].camera.pos = [0.4, 1.45, -1.2]; near.places[0].set.cameras[1].look = [0.2, 1.4, -2.4]; near.one_take.path[2].camera.look = [0.2, 1.4, -2.4];
  assert.throws(() => adOutlineFrom(near, brief()), /the end camera is 0\.3 m from .*: a held product pushed that close to the lens looks far bigger than it is/);
  // what the idea asked to see done with it is done
  const dry = copy(); dry.scenes[0].shots[2].action = "her left hand holds the green bottle, her right hand twists off the cream lid; a breath out, label to the camera"; assert.throws(() => adOutlineFrom(dry, brief()), /has the product used \("drinks"\), and no beat shows it/);
  assert.equal(adOutlineFrom(dry, brief({ idea: "She skates down the empty street to the ledge and opens the bottle" })).scenes.length, 1);
  const unopened = copy(); unopened.scenes[0].shots[1].action = "she stops at the ledge, picks the green bottle up with her right hand and drinks from it, head back"; unopened.scenes[0].shots[2].action = "her right hand twists off the cream lid; a breath out, label to the camera";
  assert.throws(() => adOutlineFrom(unopened, brief()), /in beat 2 the product is used, but no beat before it shows it being opened/);
  const lips = copy(); lips.scenes[0].shots[2].action = "her left hand holds the green bottle, her right hand twists off the cream lid; she brings it to her lips, a few swallows, a breath out"; assert.equal(adOutlineFrom(lips, brief()).scenes.length, 1, "drinking said another way");
  // a rider is a rider in every beat: a beat that only says she carves is not judged as running
  const carve = copy(); carve.scenes[0].shots[0].action = "the camera chases her low as she carves between cones and leans into the turn"; assert.equal(adOutlineFrom(carve, brief()).scenes.length, 1);
  assert.equal(adOutlineFrom(copy(), brief()).notes.some((n) => /not in view when this shot begins/.test(n)), false, "no 'not in view' note: in action it comes in late on purpose");
  // a product's own name is not light on it ("Bloom Sparkling Energy"); light words about it still are
  const sparkling = { ...brief(), products: [{ id: P, name: "Bloom Sparkling Energy", facts: "drink" }] }, named = copy(); named.scenes[0].shots[1].action = "he picks the Bloom Sparkling Energy up from beside his backpack with his right hand";
  assert.equal(adOutlineFrom(named, sparkling).one_take!.direction!.lead, "action"); const glow = copy(); glow.scenes[0].shots[1].action = "the bottle glowing on the ledge as she picks it up with her right hand"; assert.throws(() => adOutlineFrom(glow, brief()), /glowing/);
});

test("the product's size against a hand, first in its specs; a size no product of its kind can be is doubted in code, with a fix", () => {
  const can = cleanSpecs({ size: { h: 15.7, w: 5.8, d: 5.8, unit: "cm" }, label: "Bloom" });
  assert.equal(scaleWords(can), "in an adult's hand: slim and tall: 2.7 times as tall as it is wide, visibly narrower than an ordinary one of its kind; a little shorter than a hand from wrist to fingertips; the fingers wrap all the way round it and the fingertips reach the thumb");
  assert.match(specsWords(can), /^real size: 15\.7 cm tall, 5\.8 cm wide, 5\.8 cm deep \(in an adult's hand: slim and tall/);
  assert.match(scaleWords(cleanSpecs({ size: { h: 4, w: 4, unit: "cm" } })), /smaller than the palm of a hand/); assert.match(scaleWords(cleanSpecs({ size: { h: 30, w: 12, unit: "cm" } })), /about as long as a forearm; too wide to grip in one hand/);
  assert.match(scaleWords(cleanSpecs({ size: { h: 10, w: 22, unit: "cm" } })), /low and wide: 2\.2 times as wide as it is tall/); assert.equal(scaleWords(cleanSpecs({ label: "x" })), "");
  const typo = cleanSpecs({ size: { h: 1.57, w: 0.58, d: 0.58, unit: "cm" } }), issue = sizeSense(typo, "beverage")!;
  assert.match(issue.problem, /^1\.57 cm is very small for a beverage product \(smaller than a coin\)\. Did you mean 15\.7 cm x 5\.8 cm x 5\.8 cm\?/); assert.deepEqual(issue.fix_size, { h: 15.7, w: 5.8, d: 5.8, unit: "cm" });
  assert.equal(sizeSense(can, "beverage"), null); assert.equal(sizeSense(cleanSpecs({ size: { h: 300, unit: "cm" } }), "beverage")!.fix_size!.h, 30);
  assert.equal(sizeSense(cleanSpecs({ size: { h: 0.3, unit: "cm" } }), "")!.fix_size!.h, 3, "an unknown kind: only what nothing can be");
  // saved: the model could not run, the code still doubts it and the size is not used until fixed or kept
  const failed = withSense({ at: "t", issues: [], failed: true }, typo, "beverage")!; assert.equal(failed.issues.length, 1); assert.equal(sizeDoubted({ ...typo, check: failed }), true);
  assert.equal(sizeDoubted({ ...typo, check: { ...failed, kept: true } }), false, "the person said it is right");
  assert.deepEqual(withSense({ at: "t", issues: [{ field: "size", problem: "model doubt" }, { field: "label", problem: "spelling" }] }, typo, "beverage")!.issues.map((i) => i.field), ["size", "label"], "one size doubt, the code's");
  assert.equal(withSense(null, can, "beverage"), null);
});
