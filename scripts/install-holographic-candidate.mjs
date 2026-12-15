import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCandidate} from '../installer/official-ui/common.mjs';
import {assertCandidatePath} from './smoke-official-candidate.mjs';
import {verifyOfficialDesktop} from '../src/targets/official-desktop/target.mjs';
import {createOfficialDeploymentAdapters} from '../src/deployment-bundle/lib/official-adapter.mjs';
import {directoryState} from '../installer/fs-state.mjs';
import {guard, json, same, sha, state, writeAtomic, writeJson} from '../src/deployment-bundle/lib/fs.mjs';
import {createClient} from '../src/holographic-ui/client.mjs';
import {createTelemetry} from '../src/holographic-ui/telemetry.mjs';
import {createWorkspacePicker} from '../src/holographic-ui/workspace-picker.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const id = 'airules-holographic-ui';
const version = '0.1.0-candidate.1';
const supported = new Set(['0.2.2-rc.1','0.3.0-rc.2']);
const packageJson = {
  name:id, version, private:true, type:'module', main:'./index.js',
  exports:{'.':'./index.js','./client':'./client.js','./package.json':'./package.json'},
  dsh:{client:{platform:'web',inject:[
    '@deepseek-ai/dsh-client-ui-slots','@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-client-ui-session','@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-client-ui-workspace','@deepseek-ai/dsh-api-workspace-controller',
  ]}},
};

export async function buildHolographicPackage(path, hostVersion) {
  if (!supported.has(hostVersion)) throw Error('HOLOGRAPHIC_HOST_VERSION_UNSUPPORTED');
  const source = join(root,'src/holographic-ui');
  const image = await readFile(join(source,'assets/moon-valley.webp'));
  const css = (await readFile(join(source,'styles.css'),'utf8')).replace('__HOLO_BACKGROUND__',`data:image/webp;base64,${image.toString('base64')}`);
  const separateSessionStatus = hostVersion === '0.3.0-rc.2';
  const staged = structuredClone(packageJson);
  if (separateSessionStatus) staged.dsh.client.inject.push('@deepseek-ai/dsh-client-ui-session-status');
  const client = `window.__ModuleLoader__.load({id:${JSON.stringify(id)},factory:require=>(${createClient})(require,${JSON.stringify(css)},${createTelemetry},${createWorkspacePicker},${JSON.stringify({separateSessionStatus})})});\n`;
  // Parse the exact staged JS before touching the candidate profile.
  new Function(client);
  await mkdir(path);
  for (const [name, bytes] of [['package.json',JSON.stringify(staged,null,2)+'\n'],['index.js',`export const name=${JSON.stringify(id)};\nexport function apply() {}\n`],['client.js',client]]) {
    await writeFile(join(path,name),bytes,{flag:'wx'});
  }
  return directoryState(path);
}

function mergePatch(bytes) {
  const original = bytes.toString('utf8');
  if (!Buffer.from(original).equals(bytes) || original.includes(id)) throw Error('HOLOGRAPHIC_CORDIS_CONFLICT');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const base = original.replace(/^(?:\uFEFF)?\[\][ \t]*\r?\n?$/mu,match => match.startsWith('\uFEFF') ? '\uFEFF' : '');
  const row = ownedRow(eol);
  return Buffer.from(base + (base && !base.endsWith('\n') ? eol : '') + row);
}

const ownedRow = eol => ['- insert:',`    - id: ${id}`,`      name: ${id}`,''].join(eol);
function removeOwnedRow(bytes) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw Error('HOLOGRAPHIC_CORDIS_CONFLICT');
  const row = ownedRow(text.includes('\r\n') ? '\r\n' : '\n');
  const start = text.indexOf(row);
  // A first launch can append native onboarding preferences. Remove only the
  // exact, unshared block owned by this add-on and preserve every other byte.
  if (start < 0 || (start > 0 && text[start-1] !== '\n') || text.split(id).length !== 3) throw Error('HOLOGRAPHIC_CORDIS_CONFLICT');
  const tail = text.slice(start+row.length);
  if (tail && !/^(?:-|\r?\n|#)/u.test(tail)) throw Error('HOLOGRAPHIC_CORDIS_CONFLICT');
  return Buffer.from(text.slice(0,start)+tail);
}

async function candidatePaths(candidateRoot) {
  const candidate = await loadCandidate(assertCandidatePath(candidateRoot));
  await guard(candidate.root,{allowMissing:false});
  const hostVersion = candidate.manifest.source.hostVersion;
  if (!supported.has(hostVersion)) throw Error('HOLOGRAPHIC_HOST_VERSION_UNSUPPORTED');
  const releaseLockPath = join(root,'upstream/official-desktop',hostVersion,'release.lock.json');
  const {lock} = await verifyOfficialDesktop({installRoot:candidate.installRoot,releaseLockPath});
  if (lock.hostVersion !== hostVersion) throw Error('HOLOGRAPHIC_HOST_VERSION_UNSUPPORTED');
  const work = join(candidate.root,'holographic-preview');
  const cordis = join(candidate.profileRoot,'cordis.patch.yml');
  const target = join(candidate.modulesRoot,id);
  for (const path of [work,cordis,target]) await guard(path);
  return {candidate,work,cordis,target};
}

export async function installHolographicCandidate({candidateRoot, rollback = false}) {
  const {candidate,work,cordis,target} = await candidatePaths(candidateRoot);
  await createOfficialDeploymentAdapters().assertStopped(candidate);
  await mkdir(work,{recursive:true});
  const lock = join(work,'transaction.lock');
  await writeFile(lock,'holographic-candidate\n',{flag:'wx'});
  try {
    const pointer = join(work,'active.json');
    if (rollback) {
      const active = await json(pointer);
      if (!/^[a-f0-9-]{36}$/u.test(active?.transaction ?? '')) throw Error('HOLOGRAPHIC_RECEIPT_REQUIRED');
      const transaction = join(work,active.transaction);
      const receiptPath = join(transaction,'receipt.json');
      const receipt = await json(receiptPath);
      if (receipt?.status !== 'installed' || receipt.version !== version) throw Error('HOLOGRAPHIC_RECEIPT_INVALID');
      const current = await state(cordis);
      if (current.type !== 'file' || !same(await directoryState(target),receipt.package)) throw Error('HOLOGRAPHIC_PROFILE_CHANGED');
      const original = await readFile(join(transaction,'cordis.before.yml'));
      if (sha(original) !== receipt.before.sha256) throw Error('HOLOGRAPHIC_BACKUP_CHANGED');
      const observed = await readFile(cordis);
      if (sha(observed) !== current.sha256) throw Error('HOLOGRAPHIC_PROFILE_CHANGED');
      const restored = same(current,receipt.after) ? original : removeOwnedRow(observed);
      const retired = join(transaction,'removed-package');
      await rename(target,retired);
      try { await writeAtomic(cordis,restored,{expected:current}); }
      catch (error) { await rename(retired,target); throw error; }
      await writeJson(receiptPath,{...receipt,status:'rolled-back'});
      await unlink(pointer);
      return {status:'rolled-back',candidateRoot:candidate.root};
    }

    if (await json(pointer) || (await state(target)).type !== 'missing') throw Error('HOLOGRAPHIC_ALREADY_INSTALLED');
    const before = await state(cordis);
    const original = await readFile(cordis);
    if (before.type !== 'file' || sha(original) !== before.sha256) throw Error('HOLOGRAPHIC_PROFILE_CHANGED');
    const merged = mergePatch(original);
    const after = {type:'file',bytes:merged.length,sha256:sha(merged)};
    const transactionId = randomUUID();
    const transaction = join(work,transactionId);
    await mkdir(transaction);
    const staged = join(transaction,'staged-package');
    const packageState = await buildHolographicPackage(staged,candidate.manifest.source.hostVersion);
    const receiptPath = join(transaction,'receipt.json');
    const receipt = {schemaVersion:1,status:'prepared',version,before,after,package:packageState};
    await writeFile(join(transaction,'cordis.before.yml'),original,{flag:'wx'});
    await writeJson(receiptPath,receipt);
    await createOfficialDeploymentAdapters().assertStopped(candidate);
    if (!same(await state(cordis),before) || (await state(target)).type !== 'missing') throw Error('HOLOGRAPHIC_PROFILE_CHANGED');
    await rename(staged,target);
    let patchWritten = false;
    try {
      await writeAtomic(cordis,merged,{expected:before});
      patchWritten = true;
      await writeJson(receiptPath,{...receipt,status:'installed'});
      await writeJson(pointer,{transaction:transactionId});
    } catch (error) {
      if (patchWritten) await writeAtomic(cordis,original,{expected:after});
      await rename(target,join(transaction,'failed-package'));
      throw error;
    }
    return {status:'installed',version,candidateRoot:candidate.root,receiptPath};
  } finally { await unlink(lock); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode,candidateRoot,...extra] = process.argv.slice(2);
  if (!['apply','rollback'].includes(mode) || !candidateRoot || extra.length) throw Error('Usage: install-holographic-candidate.mjs apply|rollback CANDIDATE_ROOT');
  console.log(JSON.stringify(await installHolographicCandidate({candidateRoot,rollback:mode==='rollback'}),null,2));
}
