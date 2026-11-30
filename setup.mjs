#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR_JSON = path.join(PLUGIN_DIR, 'sidecars', 'deck', 'sidecar.json');
const COSPAN_DIR = path.join(os.homedir(), '.cospan');
const POLICY_PATH = path.join(COSPAN_DIR, 'quota-policy.json');

const DEFAULT_POLICY = {
  warnThreshold: 20,
  stopThreshold: 10,
  downgradeEffort: 'low',
  defaultPermission: 'readonly',
  oneTimeBypass: false,
};

function main() {
  const sidecar = JSON.parse(fs.readFileSync(SIDECAR_JSON, 'utf8'));
  const prevCommand = sidecar.command;
  sidecar.command = process.execPath;
  fs.writeFileSync(SIDECAR_JSON, JSON.stringify(sidecar, null, 2) + '\n', 'utf8');

  fs.mkdirSync(COSPAN_DIR, { recursive: true });
  let policyCreated = false;
  if (!fs.existsSync(POLICY_PATH)) {
    fs.writeFileSync(POLICY_PATH, JSON.stringify(DEFAULT_POLICY, null, 2) + '\n', 'utf8');
    policyCreated = true;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        pluginDir: PLUGIN_DIR,
        nodePath: process.execPath,
        commandUpdated: prevCommand !== process.execPath,
        policyPath: POLICY_PATH,
        policyCreated,
      },
      null,
      2
    )
  );
}

main();
