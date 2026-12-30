import {spatialSettings} from './spatial-return.mjs'
// Versioned export recipes; older Session recipes remain independently reproducible.
export const hybridPresets = {
  original2: {system:1,microphone:1,highpass:0,body:0,presence:0,compression:0,deess:0,room:0,duck:0},
  natural2: {system:.82,microphone:.9,highpass:55,body:0,presence:.6,compression:.35,deess:.12,room:.065,duck:.045},
  pop2: {system:.78,microphone:.98,highpass:65,body:-.5,presence:1.3,compression:.65,deess:.25,room:.09,duck:.11}
}
export const hybridRanges={inputDb:[-9,9],system:[0,2],microphone:[0,2],room:[0,.12],highpass:[0,120],body:[-3,3],presence:[-3,3],compression:[0,1],deess:[0,1],duck:[0,.18],predelay:[0,40],space:[0,1],echo:[0,.12],drive:[0,.4],thresholdDb:[-36,-12],master:[0,2],bodyHz:[150,600]}
export function hybridSettings(style, offsetMs, edits={}) {
  const settings={inputDb:0,predelay:12,space:0,echo:0,drive:0,thresholdDb:-22,master:1,bodyHz:320,...hybridPresets[style]}
  for(const [k,[min,max]] of Object.entries(hybridRanges)){
    if(edits[k]===undefined)continue
    if(!Number.isFinite(edits[k])||edits[k]<min||edits[k]>max)throw Error('混音参数超出范围 · '+k)
    settings[k]=edits[k]
  }
  return {...settings,offsetMs,limiter:true,backSend:0,preset:style,...(edits.spatial && {spatial:spatialSettings(edits.spatial)})}
}
