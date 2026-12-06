import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { filesIn, immutablePath, readJson, sha256 } from './release-lib.mjs';

const dir = process.argv[2] || 'dist';
const manifest = await readJson(dir + '/data/manifest.json');
const name = 'atlas-' + manifest.release_id + '.tar.gz';
await mkdir('artifacts', { recursive: true });
// Python's standard library accepts deterministic metadata on both arm64 and amd64.
const script = [
  'import gzip,sys,tarfile,pathlib',
  'root=pathlib.Path(sys.argv[1])',
  "with open(sys.argv[2],'wb') as output, gzip.GzipFile(filename='',fileobj=output,mode='wb',mtime=0) as g, tarfile.open(fileobj=g,mode='w',format=tarfile.GNU_FORMAT) as tar:",
  " for name in sorted(x for x in root.rglob('*') if x.is_file()):",
  '  info=tarfile.TarInfo(name.relative_to(root).as_posix()); info.size=name.stat().st_size; info.mode=0o644',
  "  with name.open('rb') as data: tar.addfile(info,data)"
].join('\n');
for (const [key, info] of Object.entries(manifest.files)) {
  if (sha256(await readFile(dir + '/' + immutablePath(info.path, manifest.release_id))) !== info.sha256) throw Error('Изменён файл: ' + key);
}
await filesIn(dir);
execFileSync('python3', ['-c', script, dir, 'artifacts/' + name]);
const checksum = sha256(await readFile('artifacts/' + name)) + '  ' + name + '\n';
await writeFile('artifacts/' + name + '.sha256', checksum);
console.log(checksum.trim());
