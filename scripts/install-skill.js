#!/usr/bin/env node
'use strict';
// Copies skill/SKILL.md into ~/.claude/skills/ask-user/, replacing {{PROMPTER_DIR}} with this checkout's location.
const fs = require('fs');
const path = require('path');
const os = require('os');

const root = path.resolve(__dirname, '..').replace(/\\/g, '/');
const src = fs.readFileSync(path.join(__dirname, '..', 'skill', 'SKILL.md'), 'utf8');
const out = src.replaceAll('{{PROMPTER_DIR}}', root);
const dest = path.join(os.homedir(), '.claude', 'skills', 'ask-user');
fs.mkdirSync(dest, { recursive: true });
fs.writeFileSync(path.join(dest, 'SKILL.md'), out);
console.log(`Installed skill to ${path.join(dest, 'SKILL.md')}`);
