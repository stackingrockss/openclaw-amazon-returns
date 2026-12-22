import { realpathSync,statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename,isAbsolute,resolve,sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILE } from './rules.mjs';

// Keeps OpenClaw's tools away from the file that holds the signing key. A path has many
// spellings, so this asks which file it opens instead of what it looks like, and refuses
// what it can't be sure about. It can't cover a shell; the README says what else it can't.

// The OpenClaw tools seen to take a local path (2026.12.8).
export const TOOLS=['read','write','edit','apply_patch','ls','view_image','pdf','message','image_generate','video_generate','music_generate',
  'browser','canvas','computer','nodes','dir_fetch','dir_list','file_fetch','file_write','skill_library','skill_workshop','memory_get'];
const PATH=/path|file|media|image|pdf|attach|video|audio|document|url|src/i, TEXT=/^(?:content|buffer|caption|message|text|prompt|edits|(?:old|new)_?text|file_?name)$/i;
/** @param {any} value @param {boolean} is @param {string[]} out */
function named(value,is,out) {
  if(typeof value==='string') { if(is) out.push(value); }
  else if(value && typeof value==='object') for(const [k,v] of Object.entries(value)) named(v,Array.isArray(value) ? is : (is || PATH.test(k)) && !TEXT.test(k),out);
  return out;
}
// A patch names its files on lines that start with ***.
const patched=input=>typeof input!=='string' ? [] : input.split(/\r?\n/).map(l=>l.trimStart()).filter(l=>l.startsWith('*** ') && l.includes(':')).map(l=>l.slice(l.indexOf(':')+1));

const CONTROL=/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
const stat=path=>{ try { return statSync(path); } catch(e) { return ['ENOENT','ENOTDIR','ENAMETOOLONG'].includes(e.code) ? null : undefined; } };

// True when a path given to a tool is the key file, or might be.
function closed(raw,tool,key,bases) {
  const plain=raw.replace(CONTROL,'').trim().replace(/<\/arg_value>>+$/,'');
  if(plain!==raw.trim().replace(/<\/arg_value>>+$/,'') && !/^(?:https?:\/\/|data:)/i.test(plain)) return true; // OpenClaw drops some of these, a disk doesn't
  const spelled=new Set([plain,plain.replace(/^@/,'')]);
  for(const s of [...spelled]) for(let i=0,next=s;i<3;i++) { try { next=decodeURIComponent(next); } catch { break; } spelled.add(next); }
  const own=stat(key);
  for(let path of spelled) {
    if(/^file:/i.test(path)) try { path=fileURLToPath(path.replace(CONTROL,'')); } catch { return true; }
    if(/^~(?=$|[/\\])/.test(path)) path=homedir()+path.slice(1);
    if(path.includes('\0')) return true;
    // As written and tidied up: they differ where a folder on the way is a link.
    for(const p of isAbsolute(path) ? [path,resolve(path)] : bases.flatMap(b=>[b+sep+path,resolve(b,path)])) {
      if(basename(resolve(p)).toLowerCase().startsWith(FILE)) return true;
      const at=stat(p);
      if(at===undefined || (at && own && at.dev===own.dev && at.ino===own.ino)) return true;
      if(tool==='dir_fetch' && at?.isDirectory() && own && realpathSync(key).startsWith((realpathSync(p)+sep).replace(sep+sep,sep))) return true;
    }
  }
  return false;
}
export const opensKey=({toolName,params,derivedPaths},key,bases)=>
  [...named(params,false,[]),...patched(params?.input),...(derivedPaths ?? [])].some(p=>closed(p,toolName,key,bases));
