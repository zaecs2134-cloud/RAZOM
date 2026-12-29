// Classic worker. Keep our own names separate from the WASM loader's globals.
(() => {
'use strict';
// @browsermt/bergamot-translator 0.4.9 and Mozilla translation models (MPL-2.0).
// https://github.com/browsermt/bergamot-translator and https://github.com/mozilla/translations
// enpl 2.1, plen 2.0, enuk docmt, uken 1.1. Pinned files, sizes in bytes, SHA-256.
const CDN='https://storage.googleapis.com/storage/v1/b/moz-fx-translations-data--303e-prod-translations-data/o/';
const runtime={
  js:["https://cdn.jsdelivr.net/npm/@browsermt/bergamot-translator@0.4.9/worker/bergamot-translator-worker.js", 80474, "748b2418418a2ffc6e70721aeb10098d8e6fb589ea156b91f4ae8bc3490d8f7a"],
  wasm:["https://cdn.jsdelivr.net/npm/@browsermt/bergamot-translator@0.4.9/worker/bergamot-translator-worker.wasm", 5174294, "95a2b58dd6773bf1b3f345d71f9149928b9f75f4ec9c9064c0b3e42c298671b2"]
};
const models={
  plen:{
    lex:['models/pl-en/retrain_hr_HLLa6ZwsSomB0kyBr7Iz6w/exported/lex.50.50.plen.s2t.bin.gz',2489764,'7ad8ce0f56b7537a82e7e522a48ea440395a909c547621934cf70daa1c543c36'],
    model:['models/pl-en/retrain_hr_HLLa6ZwsSomB0kyBr7Iz6w/exported/model.plen.intgemm.alphas.bin.gz',22630393,'7f37aa5e065581c02fbd5fd4f3862a714944e223055edafe23095a68f3a49a76'],
    vocab:['models/pl-en/retrain_hr_HLLa6ZwsSomB0kyBr7Iz6w/exported/vocab.plen.spm.gz',413194,'90f3d5a707eb8b221ab4139de6146e4741ab3196fbadf4562b03d727a0f8b822'],
  },
  enuk:{
    lex:['models/en-uk/docmt-vocab_a2OVwdI-Sg-SBZ_0Joqb0w/exported/lex.50.50.enuk.s2t.bin.gz',1564122,'0c368488f43c5165c341b5112a02e42a1fabcc7bd0103d56262da025a9b3196f'],
    model:['models/en-uk/docmt-vocab_a2OVwdI-Sg-SBZ_0Joqb0w/exported/model.enuk.intgemm.alphas.bin.gz',22864374,'a832a434ce97764c285dd9f7c193d0c283b80a61bf93fbafdcb8a6bd02273e12'],
    vocab:['models/en-uk/docmt-vocab_a2OVwdI-Sg-SBZ_0Joqb0w/exported/vocab.enuk.spm.gz',436850,'3e8e291d2c09f9ef98bace26e8092269807bbdad69f367d9a11b5c7c2cc009bb'],
  },
  uken:{
    lex:['models/uk-en/spring-2024_WEPBsc-zQWSDn34b5KFscw/exported/lex.50.50.uken.s2t.bin.gz',1790588,'86af22d2c43268f87fc5b5ba32485d25defceba5ed38195b27e6c25c44c07ab9'],
    model:['models/uk-en/spring-2024_WEPBsc-zQWSDn34b5KFscw/exported/model.uken.intgemm.alphas.bin.gz',12677432,'7cbdd1d664b22e757320ba47f79c7f658d3a581383e1f73868fce83b3fcad3d1'],
    vocab:['models/uk-en/spring-2024_WEPBsc-zQWSDn34b5KFscw/exported/vocab.uken.spm.gz',415266,'7dbbba94effd24a118ade251686c0cea991217c29123362b36f56ea5f2de6362'],
  },
  enpl:{
    lex:['models/en-pl/retrain_hr_fix_names_YmTlfuUsSKCbUp75UXaUuw/exported/lex.50.50.enpl.s2t.bin.gz',1874327,'6e7cbf38d9298877d9631a33a7bd3608326ba169be9a0fe9c7b2ee0c6c7e6d59'],
    model:['models/en-pl/retrain_hr_fix_names_YmTlfuUsSKCbUp75UXaUuw/exported/model.enpl.intgemm.alphas.bin.gz',22577447,'80b549e5f4d1d1db3f66f850c71683c9449a259e6eac2abe3b8f04f0781088ed'],
    vocab:['models/en-pl/retrain_hr_fix_names_YmTlfuUsSKCbUp75UXaUuw/exported/vocab.enpl.spm.gz',413194,'13b8f1dc8bf7a29d052008d78aa4429b1311f8fd0fcb63c5490fe1714b00606c'],
  },
};
async function unzip(ref) {
  const bytes=await file(ref);
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}
// Only public language packs are fetched. Inputs, translations and identifiers never leave this worker.
const PACK_CACHE = 'razom-language-v1';
let loaded = '', service, instances = [], lastProgress = 0, received = 0, total = 0;
function progress(n) {
  received += n;
  const time = performance.now();
  if (time-lastProgress>180 || received===total) {
    lastProgress=time;
    postMessage({phase:'model',done:received===total?Math.ceil(total/1000000):Math.floor(received/1000000),total:Math.ceil(total/1000000)});
  }
}
async function verify(bytes,size,digest) {
  if(bytes.byteLength!==size)return false;
  const sum=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(sum),b=>b.toString(16).padStart(2,'0')).join('')===digest;
}
async function file([path,size,digest]) {
  const url=path.startsWith('https://') ? path : CDN+encodeURIComponent(path)+'?alt=media';
  let cache;
  try {
    cache=await self.caches.open(PACK_CACHE);
    const hit=await cache.match(url);
    if(hit) {
      const bytes=await hit.arrayBuffer();
      if(await verify(bytes,size,digest)){progress(size);return bytes;}
      await cache.delete(url);
    }
  }catch{} // Storage may be disabled or full. Translation can still work.
  const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
  if(!response.ok)throw Error('network');
  const reader=response.body?.getReader();
  let bytes;
  if(reader){
    const buffer=new Uint8Array(size);
    let offset=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(offset+value.length>size)throw Error('integrity');
      buffer.set(value,offset);offset+=value.length;progress(value.length);
    }
    if(offset!==size)throw Error('integrity');
    bytes=buffer.buffer;
  } else {
    bytes=await response.arrayBuffer();progress(bytes.byteLength);
  }
  if(!await verify(bytes,size,digest))throw Error('integrity');
  try{await cache?.put(url,new Response(bytes));}catch{}
  return bytes;
}
async function start() {
  const [script,wasm]=await Promise.all([file(runtime.js),file(runtime.wasm)]);
  const src=URL.createObjectURL(new Blob([script],{type:'text/javascript'}));
  try {
    await new Promise((resolve,reject)=>{
      self.Module={
        onRuntimeInitialized: resolve,
        onAbort: ()=>reject(Error('runtime')),
        print:()=>{}, printErr:()=>{},
        instantiateWasm(imports,ready) {
          // Portable GEMM exports supplied by the bundled WASM backend.
          const gemm={};
          for (const name of ['prepare_a','prepare_b','prepare_b_from_transposed',
              'prepare_b_from_quantized_transposed','prepare_bias','multiply_and_add_bias','select_columns_of_b']) {
            const target='int8_'+name;
            const fn=target.replace(/_(.)/g,(_,c)=>c.toUpperCase())+'Fallback';
            gemm[target]=(...args)=>Module.asm[fn](...args);
          }
          WebAssembly.instantiate(wasm,{...imports,wasm_gemm:gemm})
            .then(({instance})=>ready(instance)).catch(reject);
          return {};
        }
      };
      importScripts(src);
    });
  }finally{URL.revokeObjectURL(src);}
  service=new Module.BlockingService({cacheSize:0});
}
const config = `beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 256
workspace: 64
max-length-factor: 2.0
`;
function aligned(bytes,alignment) {
  const mem=new Module.AlignedMemory(bytes.byteLength,alignment);
  mem.getByteArrayView().set(new Uint8Array(bytes));
  return mem;
}
async function loadModel(pack) {
  const [net,lex,vocab]=await Promise.all([unzip(pack.model),unzip(pack.lex),unzip(pack.vocab)]);
  const vocabs=new Module.AlignedMemoryList();
  vocabs.push_back(aligned(vocab,64));
  return new Module.TranslationModel(config,aligned(net,256),aligned(lex,64),vocabs,null);
}
function translateChunk(text) {
  const input=new Module.VectorString(), options=new Module.VectorResponseOptions();
  let result, line;
  try{
    input.push_back(text);
    options.push_back({alignment:false,qualityScores:false,html:false});
    result=instances.length===1?service.translate(instances[0],input,options)
      :service.translateViaPivoting(instances[0],instances[1],input,options);
    line=result.get(0);
    return line.getTranslatedText().trim();
  }finally{
    line?.delete();result?.delete();input.delete();options.delete();
  }
}
self.onmessage=async ({data:{from,to,text}})=>{
  try{
    if(typeof text!=='string'||text.length>5000||!['uk','en','pl'].includes(from)||!['uk','en','pl'].includes(to)||from===to||!text.trim())throw Error('pair');
    const pair=from+to;
    const packs=models[pair]?[models[pair]]:[models[from+'en'],models['en'+to]];
    if(loaded!==pair){
      if(loaded)throw Error('pair');
      received=0;
      total=[runtime,...packs].flatMap(x=>Object.values(x)).reduce((sum,x)=>sum+x[1],0);
      await start();
      for(const pack of packs)instances.push(await loadModel(pack));
      loaded=pair;
    }
    postMessage({phase:'run'});
    // Preserve line breaks and avoid dropping the tail of a long request.
    const result=text.trim().split(/(\n+)/).map(part=>{
      if (!part.trim())return part;
      const line=translateChunk(part);
      if (!line)throw Error('empty');
      return line;
    }).join('');
    if(!result.trim())throw Error('empty');
    postMessage({result});
  }catch(e){
    // Never log a request, a message or an exception containing either one.
    const reason=['network','empty','integrity','pair'].includes(e?.message)?e.message:
      e?.name==='TypeError'?'network':'runtime';
    postMessage({failed:true,reason});
  }
};
})();
