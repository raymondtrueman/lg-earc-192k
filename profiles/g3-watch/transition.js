const assert = require('assert'), fs=require('fs'),vm=require('vm');
const ko=fs.readFileSync('../O22N-43.22.04/app/payload/earc_avr_flag_6.12.44-352.ko');
for (const file of ['original.js','candidate.js']) {
 let now=5000,shift=5,hz=192000,loaded=false,calls=[],state={};
 const ctx={fs:{
   existsSync:p=>p.endsWith('hdmi1'),
   readdirSync:p=>p.endsWith('hdmi1')||p.endsWith('dsp1/output_arc')?['021c0001']:[],
   readFileSync:p=>p.endsWith('.ko')?ko:p.endsWith('/hdmi')?'HDMIConnected=1\nAudioData=1\nCodec=PCM\nSamplingRate=192000\n':p.endsWith('sndout')?'[ARC]\nOpen=1\nConnect=1\nOutputCodec=Pass-Through\n[EARC]\nEArcOnOff=On\nChannel_num=8\n':p.includes('/output_arc/')?'stride-shift=(int)'+shift+'\n':p.includes('/hdmi1/')?'start=(int)1\nchannel-num=(int)8\nsampling-freq=(int)'+hz+'\n':''
 },path:require('path').posix,sha256Hex:b=>require('crypto').createHash('sha256').update(b).digest('hex'),
 withAvrLock:f=>f(),loadConfig:()=>({avrFixEnabled:true}),avrKoPath:()=>'/earc_avr_flag_6.12.44-352.ko',avrModuleLoaded:()=>loaded,monoMs:()=>now,clearAvrLastError:()=>{},readAvrSysfsParam:k=>k==='hw_rate'?'192000':'1',
 unloadAvrModuleUnlocked:()=>{loaded=false;calls.push('unload');return true},loadAvrModule:(k,c)=>{loaded=hz===192000;calls.push((loaded?'load':'busy')+c);return {ok:loaded,busy:!loaded}},appendDiagEvent:()=>{}};
 let src=fs.readFileSync(file==='original.js'?process.argv[2]:process.argv[3],'utf8');
 vm.runInNewContext(src.slice(src.indexOf('function readActiveHdmiAudio'),src.indexOf('function isWatcherCmdline')),ctx);
 function tick(){now+=270;ctx.syncAvrFlag({},'',state,true)}
 tick();tick();assert(loaded);shift=3;hz=48000;tick();tick();shift=5;hz=192000;tick();tick();
 console.log(file,calls);assert.deepStrictEqual(calls,file==='original.js'?['load8','unload','busy2','load8']:['load8']);
}
