const assert = require('assert'), vm = require('vm'), fs = require('fs');
const src=fs.readFileSync(process.argv[2],'utf8');
let data=1,ch=8, dsp=8, rate=192000, link=true, pass=true, now=10000, loaded=false, calls=[], fail=false, target='6.12.44-352', state={}, signal='PCM';
let real=true;
const ko=fs.readFileSync('../O22N-43.22.04/app/payload/earc_avr_flag_6.12.44-352.ko');
const ctx={sha256Hex:b=>require('crypto').createHash('sha256').update(b).digest('hex'),fs:{
 existsSync:p=>p.endsWith('hdmi1'), readdirSync:()=>['021c0001'],
 readFileSync:p=>p.endsWith('.ko')?(real?ko:Buffer.from('other')):p.endsWith('hdmi')?'HDMIConnected=1\nAudioData='+data+'\nCodec=PCM\nSamplingRate=192000\n':p.endsWith('sndout')?'[ARC]\nOpen=1\nConnect=1\nOutputCodec='+(pass?'Pass-Through':'PCM')+'\n[EARC]\nEArcOnOff='+(link?'On':'Off')+'\nChannel_num='+ch+'\n':
 'start=(int)1\nchannel-num=(int)'+dsp+'\nsampling-freq=(int)'+rate+'\n'
},path:require('path').posix,withAvrLock:fn=>fn(),loadConfig:()=>({avrFixEnabled:true}),avrKoPath:()=>'/earc_avr_flag_'+target+'.ko',avrModuleLoaded:()=>loaded,
 readActiveHdmiAudio:()=>({codec:signal,sampleRate:192000}),readOutputArcChannels:()=>ch,monoMs:()=>now,clearAvrLastError:()=>{},readAvrSysfsParam:k=>k==='hw_rate'?'192000':'1',
 unloadAvrModuleUnlocked:n=>{calls.push('off:'+!!n);loaded=false;return true},loadAvrModule:(k,c)=>{calls.push(c);loaded=!fail;return {ok:loaded,busy:fail}},appendDiagEvent:()=>{}};
vm.runInNewContext(src.slice(src.indexOf('function isNativeCompressedAudio'),src.indexOf('function readOutputArcChannels'))+src.slice(src.indexOf('function g3OutputChannels'),src.indexOf('function isWatcherCmdline')),ctx);
function tick(ms=300){now+=ms;ctx.syncAvrFlag({},'',state,true)}
ch=2;for(let i=0;i<80;i++) tick();assert.deepStrictEqual(calls,[]);
ch=8;data=0;tick();tick();assert(!loaded);data=1;rate=48000;tick();tick();rate=192000;link=false;tick();tick();link=true;pass=false;tick();tick();pass=true;tick();assert.equal(calls.length,0);
tick();tick();assert.deepStrictEqual(calls,[8]);signal='NO_AUDIO';tick();assert(!loaded);
signal='PCM';dsp=ch=2;tick();tick();tick();dsp=ch=8;tick();tick();assert.deepStrictEqual(calls,[8,'off:false',8]);
signal='MAT';tick();assert.equal(calls.pop(),'off:true');
signal='PCM';dsp=ch=2;tick();tick(1050);assert.equal(calls.pop(),2);
signal='NO_AUDIO';tick();signal='PCM';ch=dsp=8;fail=true;tick();tick();assert(!loaded);fail=false;tick();assert(!loaded);tick();assert(loaded);
let before=calls.length;
ch=2;tick();tick();assert(loaded);assert.equal(calls.length,before);
ch=8;tick();assert.equal(calls.length,before);
signal='NO_AUDIO';tick();signal='PCM';tick();assert(!loaded);
tick(1500);assert(!loaded);tick();assert(loaded);
signal='NO_AUDIO';tick();real=false;signal='PCM';tick();assert(loaded);
signal='NO_AUDIO';tick();real=true;target='other';signal='PCM';tick();assert(loaded);
console.log('PASS mismatch, delayed DSP, eARC off, wrong output, stable 8ch, idle, transient 2ch, native MAT, stable stereo, busy retry, other kernels');
let num=calls.length;
target='6.12.44-352';ch=2;dsp=8;
for(let i=0;i<5;++i) tick();assert(loaded);
tick();assert(!loaded);assert.equal(calls.length,num+1);
for(let i=0;i<30;++i) tick();assert(!loaded);assert.equal(calls.length,num+1);
ch=8;tick();assert(!loaded);tick();assert(loaded);
signal='NO_AUDIO';tick();signal='PCM';
ch=2;dsp=8;tick();ch=8;tick();tick();assert(loaded);
ch=2;dsp=2;tick();tick(1050);assert(loaded);assert.equal(calls.pop(),2);
console.log('PASS bounded mismatch, sustained disagreement, eight channel recovery, live stereo change');
