// Audio and translation run on this device in a dedicated module worker.
import {env, pipeline} from './transformers.min.js';
env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
env.backends.onnx.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/';
let pipe = null, loaded = '';
function progress(event) {
  if (event.status === 'progress' && event.file.endsWith('.onnx')) {
    postMessage({phase:'model', done:Math.round(event.loaded / 1048576), total:Math.round(event.total / 1048576)});
  }
}
async function load(kind, name) {
  if (pipe && loaded === name) return pipe;
  if (pipe) await pipe.dispose();
  pipe = null;
  pipe = await pipeline(kind, name, {dtype:'q8', device:'wasm', progress_callback:progress});
  loaded = name;
  return pipe;
}
function parts(value) {
  const result = [];
  let rest = value.trim();
  while(rest.length > 300) {
    const chunk = rest.slice(0,300);
    const end = Math.max(chunk.lastIndexOf('. '),chunk.lastIndexOf('! '),chunk.lastIndexOf('? '),chunk.lastIndexOf('\n'));
    let split = end > 90 ? end+1 : chunk.lastIndexOf(' ');
    if(split < 60) split = 300;
    result.push(rest.slice(0,split));
    rest=rest.slice(split).trim();
  }
  if(rest) result.push(rest);
  return result;
}
self.onmessage = async ({data}) => {
  try {
    if (data.kind==='speech') {
      const asr=await load('automatic-speech-recognition','Xenova/whisper-tiny');
      postMessage({phase:'run'});
      const out = await asr(data.samples,{language: data.lang, task:'transcribe',max_new_tokens:160});
      postMessage({result:out.text.trim()});
    } else {
      const {from,to,text}=data;
      const multi = [from,to].includes('pl');
      const translator=await load('translation',multi?'Xenova/m2m100_418M':'Xenova/opus-mt-'+from+'-'+to);
      postMessage({phase:'run'});
      const out=[];
      for(const part of parts(text)){
        const r=await translator(part,{...(multi?{src_lang:from,tgt_lang:to}:{}),max_new_tokens:240});
        out.push(r[0].translation_text.trim());
      }
      postMessage({result:out.join(' ')});
    }
  } catch { postMessage({failed:true}); }
};
