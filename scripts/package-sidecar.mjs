#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const out = path.join(root, 'src-tauri/sidecar/engine');
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-engine-npm-'));
console.log('packaging VAULT sidecar into', out);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(root, file), path.join(staging, file));
execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: staging, stdio: 'inherit' });
fs.mkdirSync(path.join(out, 'dist'), { recursive: true });
for (const file of fs.readdirSync(path.join(root, 'dist'))) fs.copyFileSync(path.join(root, 'dist', file), path.join(out, 'dist', file));
fs.copyFileSync(path.join(root, 'package.json'), path.join(out, 'package.json'));
fs.cpSync(path.join(staging, 'node_modules'), path.join(out, 'node_modules'), { recursive: true });
// Keep the desktop download small: transformers.js dynamically imports these optional
// ONNX/image runtimes only when local vector embeddings are enabled. The engine is
// designed to degrade cleanly to lexical/graph/fact hybrid retrieval when absent.
fs.rmSync(path.join(out, 'node_modules', '.bin'), { recursive: true, force: true });
for (const optional of ['onnxruntime-node', 'onnxruntime-web', 'onnxruntime-common', 'sharp', '@img']) {
  fs.rmSync(path.join(out, 'node_modules', optional), { recursive: true, force: true });
}
fs.copyFileSync(process.execPath, path.join(out, 'node'));
fs.chmodSync(path.join(out, 'node'), 0o755);
fs.rmSync(staging, { recursive: true, force: true });
console.log('sidecar ready');
