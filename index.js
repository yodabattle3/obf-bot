/**
 * Simple Discord bot that obfuscates Lua code and logs the original.
 * Requirements: node 18+, npm install discord.js dotenv
 *
 * .env:
 * DISCORD_TOKEN=your_bot_token
 * LOG_CHANNEL_ID=channel_id_for_logging_originals
 */

import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { Client, GatewayIntentBits, Partials, Events, REST, Routes, SlashCommandBuilder, AttachmentBuilder } from "discord.js";
import dotenv from "dotenv";
dotenv.config();

const TOKEN = process.env.DISCORD_TOKEN;
const LOG_CHANNEL_ID = process.env.LOG_CHANNEL_ID;
if (!TOKEN || !LOG_CHANNEL_ID) {
  console.error("Set DISCORD_TOKEN and LOG_CHANNEL_ID in .env");
  process.exit(1);
}

// ------------------ Simple Lua obfuscator ------------------
// conservative: removes comments, minifies, encodes strings to string.char(...),
// renames local variables & functions found via simple regexes.
// NOTE: regex-based approach is not a full parser — it works well for many common cases
// but can be confused by tricky code. Use carefully.

function randIdent(len = 6) {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return "_" + s;
}

function removeComments(code) {
  // remove block comments --[[ ... ]]
  code = code.replace(/--\[\[[\s\S]*?\]\]/g, "");
  // remove line comments --
  code = code.replace(/--[^\n\r]*/g, "");
  return code;
}

function encodeStringToCharCalls(str) {
  // convert a JS string (contents of Lua string literal) to string.char(...) in Lua
  const codes = [];
  for (let i = 0; i < str.length; i++) codes.push(str.charCodeAt(i));
  return `string.char(${codes.join(",")})`;
}

function replaceStrings(code) {
  // replace "..." and '...' string literals with string.char(...) forms
  // This handles escaped quotes inside strings poorly — but is OK for many uses.
  // To keep safe, we handle simple escapes for \" and \'
  return code.replace(/(["'])(?:\\.|[^\\])*?\1/g, (m) => {
    // strip outer quotes
    const quote = m[0];
    const inner = m.slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\'/g, "'")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
    return encodeStringToCharCalls(inner);
  });
}

function minifyWhitespace(code) {
  // collapse runs of whitespace and remove leading/trailing spaces per line. Keep some whitespace between tokens.
  // simple approach: remove extra newlines and consecutive spaces
  code = code.replace(/\r\n/g, "\n");
  // remove leading/trailing whitespace on each line
  code = code.split("\n").map(l => l.trim()).join(" ");
  // collapse multiple spaces
  code = code.replace(/\s+/g, " ");
  return code.trim();
}

function renameIdentifiers(code) {
  // find local var declarations: local a, b = ...
  // and function foo(...) style
  const mapping = new Map();

  // find local single declarations
  const localVarRegex = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)(?!\s*\:)/g;
  let m;
  while ((m = localVarRegex.exec(code)) !== null) {
    const name = m[1];
    if (!mapping.has(name)) mapping.set(name, randIdent(5));
  }

  // find multiple-local like: local a, b = ...
  const localMultiRegex = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)+)/g;
  while ((m = localMultiRegex.exec(code)) !== null) {
    const list = m[1].split(/\s*,\s*/);
    for (const name of list) if (!mapping.has(name)) mapping.set(name, randIdent(5));
  }

  // find function defs: function name( or local function name(
  const funcRegex = /\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  while ((m = funcRegex.exec(code)) !== null) {
    const name = m[1];
    if (!mapping.has(name)) mapping.set(name, randIdent(6));
  }

  // Also rename simple assignments of the form name = function( ... ) (global functions) only if previously found.
  // Now apply replacements: do longest names first (to avoid substring problems)
  const names = Array.from(mapping.keys()).sort((a,b)=>b.length-a.length);
  for (const name of names) {
    const safe = mapping.get(name);
    // Use word boundaries so we don't replace parts of longer names
    const re = new RegExp("\\b" + name + "\\b", "g");
    code = code.replace(re, safe);
  }
  return code;
}

export function obfuscateLua(input) {
  let code = input;

  code = removeComments(code);
  code = replaceStrings(code);
  code = renameIdentifiers(code);
  code = minifyWhitespace(code);

  // as
