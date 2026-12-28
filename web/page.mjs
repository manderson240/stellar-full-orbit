import { mountLive } from './live.mjs';
import { mountReview } from './review.mjs';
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
let run = 0;

function drawStage(scene, stage = $('stage')) {
  stage.dataset.coin = scene.coin;
  scene.seats.forEach((s, i) => { stage.querySelectorAll('.seat')[i].dataset.is = s; });
  const seats = scene.seats.map((s, i) => `reviewer ${i + 1} ${{ empty: 'not in', joined: 'joined', yes: 'voted yes', no: 'voted no' }[s]}`);
  stage.querySelector('title').textContent = `The money is with the ${scene.coin === 'escrow' ? 'escrow contract' : scene.coin}. ${seats.join(', ')}.`;
}

/** The visitor's own job gets a copy of the picture, with its own amount. */
function liveStage() {
  const svg = $('stage').querySelector('svg').cloneNode(true);
  for (const el of svg.querySelectorAll('[id]')) el.removeAttribute('id');
  svg.querySelector('title').id = 'live-stage-title';
  svg.setAttribute('aria-labelledby', 'live-stage-title');
  svg.querySelector('.coin circle').setAttribute('r', '24');
  svg.querySelector('.coin text').textContent = '100 XLM';
  $('live-stage').replaceChildren(svg);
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

function start(jobId) {
  story = buildStory({ deployments: data.deployments, job: data.snap.jobs.find((j) => j.jobId === jobId), steps: data.steps.jobs.find((j) => j.jobId === jobId).steps, readOn: data.steps.readOn });
  run += 1; // an answer still on its way belongs to the job shown before
  checking = false;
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
  const mine = ++run;
  $('result').innerHTML = '<p>Reading Stellar testnet…</p>';
  const result = await runCheck({
    snap: data.snap, pinned: data.pinned, deployments: data.deployments, steps: data.steps, stepsPinned: data.stepsPinned, jobId: story.jobId,
    openReader: async () => (await import('../src/rpc.mjs')).createReader({ kernel: data.deployments.jobs, evaluator: data.deployments.evaluator }),
  });
  if (mine !== run) return;
  checking = false;
  $('result').innerHTML = checkHtml(result);
}

/** The Stellar code is 1 MB or so, so it loads on the first press. For a job it makes the job's accounts, with no argument one reviewer. */
async function connect(guest) {
  const [{ rpc }, { createReader, RPC_URL }, { createReviewer, createWallet }, { fetchTx }] = await Promise.all([
    import('@stellar/stellar-sdk'), import('../src/rpc.mjs'), import('../src/wallet.mjs'), import('../src/horizon.mjs')]);
  const { jobs: kernel, evaluator, router } = data.deployments;
  const server = new rpc.Server(RPC_URL, { timeout: 15000 });
  const own = guest === undefined ? { reviewer: createReviewer({ server, evaluator }) } : { wallet: createWallet({ server, kernel, evaluator, router, guest }) };
  return { ...own, reader: createReader({ server, kernel, evaluator }), fetchTx };
}

try {
  const [deployments, steps, snap, pinned, stepsPinned] = await Promise.all([
    ...['deployments.json', 'steps.json', 'snapshot/testnet.json'].map((f) => get(f).then((r) => r.json())),
    ...['snapshot/testnet.json.keccak256', 'steps.json.keccak256'].map((f) => get(f).then((r) => r.text()).then((t) => t.trim())),
  ]);
  data = { deployments, steps, snap, pinned, stepsPinned };
  $('start').onclick = () => start('2');
  $('next').onclick = () => show(at + 1);
  $('back').onclick = () => (at === 0 ? home() : show(at - 1));
  $('other').onclick = () => start(story.paid ? '3' : '2');
  $('run-check').onclick = check;
  liveStage();
  mountLive({ $, connect, draw: (scene) => drawStage(scene, $('live-stage')) });
  mountReview({ $, connect: () => connect(), page: `${location.origin}${location.pathname}` });
  $('start').disabled = false;
} catch (e) {
  $('load-error').hidden = false;
  $('load-error').textContent = `The recorded job did not load (${e.message}). Reload the page, or read the same facts in the README on GitHub.`;
}
