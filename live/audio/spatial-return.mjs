// Post-fader vocal aux. Delay lengths and filter design assume the mix bus's 48 kHz.
export const spaces = {
  off:   {early:0, late:0, diffuse:0, decay:.6, preMs:12, width:.72, tone:5200},
  room:  {early:.78, late:.54, diffuse:.20, decay:.46, preMs:7, width:.68, tone:4900},
  plate: {early:0, late:.34, diffuse:1, decay:1.18, preMs:22, width:.78, tone:6400},
  blend: {early:.305, late:.515, diffuse:.83, decay:.88, preMs:12, width:.75, tone:5600}
}
export const spatialRanges={amount:[0,1],preMs:[0,45],decay:[.20,1.6],tone:[2500,8500],width:[0,1]}
// Versioned copies of the actual 2.2 A / D / tail-comparison render recipes.
export const spacePresets={
  'space-dry':{label:'原始声音',mode:'off',amount:.42,preMs:12,decay:.6,tone:5200,width:.72},
  'space-natural':{label:'自然空间',mode:'blend',amount:.42,preMs:12,decay:.88,tone:5600,width:.75},
  'space-enhanced':{label:'空间增强',mode:'blend',amount:.68,preMs:24,decay:1.35,tone:4500,width:.75}
}
export const isSpacePreset=id=>Object.hasOwn(spacePresets,id)
export function spaceRecipe(id,offsetMs,edit={}){
  if(!isSpacePreset(id))throw Error('未知空间预设')
  const recipe={preset:id,mixEngineVersion:'2.3',system:.82,microphone:.82,master:1,offsetMs,limiter:true,
    highpass:48,compression:.38,room:.105,body:0,presence:1.4,deess:.12,backSend:0}
  for(const key of ['system','microphone','master','highpass','compression','room','body','presence','deess','offsetMs']){
    if(edit[key]!==undefined)recipe[key]=edit[key]
  }
  return {...recipe,spatial:spatialSettings(edit.spatial??spacePresets[id])}
}
export function spatialSettings(input){
  if(input===undefined)return undefined
  if(!input || !Object.hasOwn(spaces,input.mode))throw Error('未知人声空间类型')
  const out={mode:input.mode}
  for(const [key,[min,max]] of Object.entries(spatialRanges)){
    const v=input[key]??(key==='amount'?.42:spaces[input.mode][key])
    if(!Number.isFinite(v)||v<min||v>max)throw Error('人声空间参数超出范围 · '+key)
    out[key]=v
  }
  return out
}
export function spatialTail(settings){
  return !settings || settings.mode==='off'||!settings.amount?0:Math.ceil((settings.decay*1.4+.15)*48000)
}
const lengths=[1117,1487,1789,2081]
function diffuser(length,gain){
  const line=new Float32Array(length)
  let pos=0
  return input=>{
    const delayed=line[pos],out=delayed-gain*input
    line[pos]=input+gain*out
    if(++pos===length)pos=0
    return out
  }
}
export function spatialReturn(){
  const history=new Float32Array(8192), lines=lengths.map(n=>new Float32Array(n))
  const cursor=new Uint16Array(4), state=new Float64Array(4)
  const diffuseA=diffuser(173,.61),diffuseB=diffuser(379,.58),diffuseC=diffuser(557,.51)
  const cur=new Float64Array(12),dest=cur.slice(),step=cur.slice()
  const out=new Float64Array(2)
  let ramp=0,pos=0,bass=0,lp=0
  function tap(index,fraction){
    return history[index&8191]*(1-fraction)+history[(index-1)&8191]*fraction
  }
  function update(settings,initial=false){
    const s=settings??{...spaces.off,mode:'off',amount:0}, p=spaces[s.mode]
    dest.set([s.amount*.52,p.early,p.late,p.diffuse,s.preMs*48,s.width,
      1-Math.exp(-2*Math.PI*s.tone/48000),settings?1:0,
      ...lengths.map(n=>10**(-3*n/(48000*s.decay)))])
    if(initial){cur.set(dest);ramp=0}
    else {ramp=1440;for(let i=0;i<cur.length;i++)step[i]=(dest[i]-cur[i])/ramp}
  }
  const bus={out,legacy:1,update,run(input){
    if(ramp){for(let i=0;i<cur.length;i++)cur[i]+=step[i];if(!--ramp)cur.set(dest)}
    bus.legacy=1-cur[7]
    // Restrict bass and sibilance only in the return. The original dry input stays centered.
    bass+=.01945*(input-bass)
    lp+=cur[6]*(input-bass-lp)
    history[pos]=lp
    const pre=Math.floor(cur[4]), f=cur[4]-pre, at=pos-pre
    const delayed=tap(at,f)
    const el=.62*tap(at-389,f)+.32*tap(at-811,f)-.22*tap(at-1357,f)
    const er=.54*tap(at-487,f)-.28*tap(at-991,f)+.34*tap(at-1583,f)
    const dispersed=diffuseC(diffuseB(diffuseA(delayed)))
    const excitation=delayed+(dispersed-delayed)*cur[3]
    // Four mutually coupled delay lines, orthogonal feedback and HF damping.
    let sum=0
    for(let k=0;k<4;k++){
      state[k]+=(.24+.68*cur[6])*(lines[k][cursor[k]]-state[k])
      sum+=state[k]
    }
    for(let k=0;k<4;k++){
      lines[k][cursor[k]]=(k===3?-excitation:excitation)+(sum*.5-state[k])*cur[8+k]
      if(++cursor[k]===lengths[k])cursor[k]=0
    }
    const mid=cur[1]*(el+er)*.5+cur[2]*(state[0]+state[1]-state[2]+state[3])*.5
    const side=cur[5]*(cur[1]*(el-er)*.5+cur[2]*(state[0]-state[1]+state[2]+state[3])*.5)
    out[0]=cur[0]*cur[7]*(mid+side);out[1]=cur[0]*cur[7]*(mid-side)
    pos=(pos+1)&8191
  }}
  return bus
}
