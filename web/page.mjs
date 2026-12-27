import { buildStory, checkHtml, runCheck, sceneHtml } from './story.mjs';

const $ = (id) => document.getElementById(id);
const get = async (path) => {
  const res = await fetch(new URL(`../docs/${path}`, import.meta.url));
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res;
};

let data;
let story;
let at = 0;
let checking = false;

function drawStage(scene) {
  const stage = $('stage');
  stage.dataset.coin = scene.coin;
  scene.seats.forEach((s, i) => { $(`seat${i}`).dataset.is = s; });
  const seats = scene.seats.map((s, i) => `reviewer ${i + 1} ${{ empty: 'not in', joined: 'joined', yes: 'voted yes', no: 'voted no' }[s]}`);
  $('stage-title').textContent = `The money is with the ${scene.coin === 'escrow' ? 'escrow contract' : scene.coin}. ${seats.join(', ')}.`;
}

function show(i) {
  at = i;
  const scene = story.scenes[i];
  const last = i === story.scenes.length - 1;
  $('scene').innerHTML = sceneHtml(scene, i, story.scenes.length);
  $('back').textContent = i === 0 ? 'Start over' : 'Back';
  $('next').hidden = last;
  $('other').hidden = !last;
  $('other').textContent = story.paid ? 'Now see a rejected job' : 'See the paid job again';
  drawStage(scene);
  const heading = $('scene').querySelector('h2');
  heading.focus({ preventScroll: true });
  if ([$('stage'), heading].some((el) => el.getBoundingClientRect().top < 0)) $('play').scrollIntoView();
}

const stepsOf = (jobId) => data.steps.jobs.find((j) => j.jobId === jobId).steps;

function start(jobId) {
  story = buildStory({ deployments: data.deployments, job: data.snap.jobs.find((j) => j.jobId === jobId), steps: stepsOf(jobId), readOn: data.steps.readOn });
  $('intro').hidden = true;
  $('story').hidden = false;
  $('check').hidden = false;
  $('check-job').textContent = `job ${jobId}, the ${story.paid ? 'paid' : 'rejected'} one,`;
  $('source').textContent = story.source;
  $('result').innerHTML = '';
  show(0);
}

function home() {
  for (const id of ['story', 'check']) $(id).hidden = true;
  $('intro').hidden = false;
  drawStage({ coin: 'buyer', seats: ['empty', 'empty', 'empty'] });
  $('start').focus();
}

async function check() {
  if (checking) return;
  checking = true;
  const { jobId } = story;
  $('result').innerHTML = '<p>Reading Stellar testnet…</p>';
  const result = await runCheck({
    snap: data.snap, pinned: data.pinned, deployments: data.deployments, steps: stepsOf(jobId), jobId,
    openReader: async () => (await import('../src/rpc.mjs')).createReader({ kernel: data.deployments.jobs, evaluator: data.deployments.evaluator }),
  });
  checking = false;
  if (story.jobId === jobId) $('result').innerHTML = checkHtml(result);
}

try {
  const [deployments, steps, snap, pinned] = await Promise.all([
    ...['deployments.json', 'steps.json', 'snapshot/testnet.json'].map((f) => get(f).then((r) => r.json())),
    get('snapshot/testnet.json.keccak256').then((r) => r.text()),
  ]);
  data = { deployments, steps, snap, pinned: pinned.trim() };
  $('start').onclick = () => start('2');
  $('next').onclick = () => show(at + 1);
  $('back').onclick = () => (at === 0 ? home() : show(at - 1));
  $('other').onclick = () => start(story.paid ? '3' : '2');
  $('run-check').onclick = check;
  $('start').disabled = false;
} catch (e) {
  $('load-error').hidden = false;
  $('load-error').textContent = `The recorded job did not load (${e.message}). Reload the page, or read the same facts in the README on GitHub.`;
}
