// Prints the CHANGELOG.md section of a version: the lines under its
// "## <version>" heading, up to the next "## " heading. The release job in
// ci.yml uses it as the GitHub release notes, and checks it before offering a
// release. Exit 1 if the version has no section, or an empty one.
//
//   node scripts/release-notes.mjs [<version>]    (default: package.json's)
import { readFileSync } from 'node:fs';

const version = process.argv[2] ?? JSON.parse(readFileSync('package.json', 'utf8')).version;
const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');

const start = lines.findIndex((line) => line.trim() === `## ${version}`);
if (start === -1) {
  console.error(`CHANGELOG.md has no "## ${version}" section. Add one before releasing.`);
  process.exit(1);
}
const next = lines.findIndex((line, i) => i > start && line.startsWith('## '));
const notes = lines.slice(start + 1, next === -1 ? lines.length : next).join('\n').trim();
if (notes === '') {
  console.error(`The "## ${version}" section of CHANGELOG.md is empty.`);
  process.exit(1);
}
process.stdout.write(`${notes}\n`);
