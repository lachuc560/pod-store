#!/usr/bin/env node
/**
 * Measures WCAG 2.1 contrast ratios for text and button pairs in dist/tokens.css.
 * Exits non-zero if any required pair is below 4.5:1 or missing.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cssPath = join(here, 'dist/tokens.css');
const css = readFileSync(cssPath, 'utf8');

const vars = new Map();
for (const line of css.split('\n')) {
  const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
  if (m) {
    vars.set(m[1], m[2].trim());
  }
}

function resolveVar(name, depth = 0) {
  if (depth > 8) return undefined;
  let val = vars.get(name);
  if (!val) return undefined;
  const ref = val.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
  if (ref) {
    return resolveVar(ref[1], depth + 1);
  }
  return val;
}

function parseHex(color) {
  if (!color || !color.startsWith('#')) return null;
  const hex = color.slice(1);
  if (hex.length === 3) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  if (hex.length === 6) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

function relativeLuminance([r, g, b]) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA, hexB) {
  const rgbA = parseHex(hexA);
  const rgbB = parseHex(hexB);
  if (!rgbA || !rgbB) return null;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

const MIN_RATIO = 4.5;

const pairs = [
  ['primary text on page', '--color-text-primary', '--color-surface-page'],
  ['secondary text on page', '--color-text-secondary', '--color-surface-page'],
  ['tertiary text on page', '--color-text-tertiary', '--color-surface-page'],
  ['primary text on sunken', '--color-text-primary', '--color-surface-sunken'],
  ['secondary text on sunken', '--color-text-secondary', '--color-surface-sunken'],
  ['link text on page', '--color-text-link', '--color-surface-page'],
  ['link hover on page', '--color-text-link-hover', '--color-surface-page'],
  ['primary button text on bg', '--color-button-primary-text', '--color-button-primary-bg'],
  ['primary button text on hover', '--color-button-primary-text', '--color-button-primary-bg-hover'],
  ['primary button text on active', '--color-button-primary-text', '--color-button-primary-bg-active'],
  ['text on primary action', '--color-text-on-action', '--color-action-primary'],
  ['text on destructive action', '--color-text-on-action', '--color-action-destructive'],
  ['primary text on secondary action', '--color-text-primary', '--color-action-secondary'],
  ['input text on input bg', '--color-input-text', '--color-input-bg'],
  ['input placeholder on input bg', '--color-input-placeholder', '--color-input-bg'],
  ['error feedback text on bg', '--color-feedback-error-text', '--color-feedback-error-bg'],
  ['success feedback text on bg', '--color-feedback-success-text', '--color-feedback-success-bg'],
  ['warning feedback text on bg', '--color-feedback-warning-text', '--color-feedback-warning-bg'],
  ['info feedback text on bg', '--color-feedback-info-text', '--color-feedback-info-bg'],
];

let failed = 0;
for (const [label, fgVar, bgVar] of pairs) {
  const fg = resolveVar(fgVar);
  const bg = resolveVar(bgVar);
  const ratio = contrastRatio(fg, bg);
  if (ratio === null) {
    console.error(`FAIL  ${label}: missing or non-hex token (${fgVar}=${fg}, ${bgVar}=${bg})`);
    failed++;
    continue;
  }
  const ok = ratio >= MIN_RATIO;
  const status = ok ? 'PASS' : 'FAIL';
  console.log(`${status}  ${ratio.toFixed(2)}:1  ${label} (${fg} on ${bg})`);
  if (!ok) failed++;
}

if (failed > 0) {
  console.error(`\nContrast check failed: ${failed} pair(s) below ${MIN_RATIO}:1`);
  process.exit(1);
}
console.log(`\nContrast check passed: all ${pairs.length} pairs >= ${MIN_RATIO}:1`);
