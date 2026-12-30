const {loudness,bleedMeter}=require('./mix-meter.cjs')
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v))
const db=p=>10*Math.log10(Math.max(1e-12,p))
const quantile=(hist,f,origin=-100)=>{
  const n=hist.reduce((a,b)=>a+b,0);if(!n)return null
  let total=0
  for(let i=0;i<hist.length;i++){total+=hist[i];if(total>=n*f)return i+origin}
}
function channel(){
  const meter=loudness(),active=new Uint32Array(121)
  const low=[0,0],smooth=[0,0],bands=[0,0,0]
  let peak=0,total=0,n=0,frames=0,energy=0,hf=0,activeWindows=0,essWindows=0
  return {push(samples){
    meter.push(samples)
    for(let j=0;j<samples.length;j+=2){
      for(let c=0;c<2;c++){
        const x=samples[j+c];low[c]+=.038*(x-low[c]);smooth[c]+=.544*(x-smooth[c])
        const h=(x-smooth[c])**2
        bands[0]+=low[c]**2;bands[1]+=(smooth[c]-low[c])**2;bands[2]+=h
        energy+=x*x;hf+=h;peak=Math.max(peak,Math.abs(x))
      }
      frames++
      if(++n===4800){
        const level=db(energy/(2*n)),bin=clamp(Math.round(level)+100,0,120)
        total+=energy
        if(level>-48){active[bin]++;activeWindows++;if(hf/energy>.085)essWindows++}
        n=0;energy=hf=0
      }
    }
  },result(){
    const sum=bands.reduce((a,b)=>a+b,0)||1
    return {lufs:meter.result(),shortTermP50:meter.shortTerm(),rmsDb:db((total+energy)/(2*Math.max(1,frames))),peak,activeSeconds:activeWindows*.1,
      activeDb:quantile(active,.5),dynamicDb:(quantile(active,.9)??0)-(quantile(active,.1)??0),
      spectrum:bands.map(x=>x/sum),sibilantFraction:essWindows/Math.max(1,activeWindows)}
  }}
}
function assistant(){
  const vocal=channel(),backing=channel(),bleed=bleedMeter()
  const overlap=new Uint32Array(121)
  let n=0,vPower=0,bPower=0
  return {push(b,m){
    vocal.push(m);backing.push(b);bleed.push(b,m)
    for(let i=0;i<m.length;i+=2){
      vPower+=m[i]*m[i];bPower+=(b[i]*b[i]+b[i+1]*b[i+1])*.5
      if(++n===4800){
        const vd=db(vPower/n),bd=db(bPower/n)
        if(vd>-48 && bd>-48)overlap[clamp(Math.round(bd-vd)+60,0,120)]++
        n=0;vPower=bPower=0
      }
    }
  },finish(){
    const v=vocal.result(),b=backing.result(),leak=bleed.result()
    if(v.activeDb===null||b.activeDb===null)throw Error('可测量的双轨声音不足，请手动调整')
    // Use paired 100 ms windows. Never infer a large correction from a
    // single transient or from unrelated phrases on the two tracks.
    const windows=overlap.reduce((sum,count)=>sum+count,0)
    if(windows<5)throw Error('同时有声的片段不足半秒，请手动调整人声平衡')
    const relative=quantile(overlap,.5,-60)
    const limit=leak.suspected?6:windows<15?10:36
    const delta=clamp(relative,-limit,limit)
    const ratio=10**(delta/20)
    // Preserve the requested ratio after capping boost. For large offsets
    // turn down the louder lane instead of driving the limiter harder.
    const system=Math.min(.8/Math.sqrt(ratio),1.18,1.9/ratio)
    const microphone=system*ratio
    const edit={system,microphone,highpass:v.spectrum[0]>.65?72:48,body:clamp((.50-v.spectrum[0])*4,-1.6,.8),
      presence:clamp((b.spectrum[1]-v.spectrum[1])*3+.5,0,1.5),compression:clamp(v.dynamicDb/24,.2,.8),
      thresholdDb:clamp(v.activeDb+3,-32,-15),deess:clamp(2*v.sibilantFraction,0,.65),
      duck:leak.suspected?0:clamp((b.lufs-v.lufs+8)/120,0,.12),room:leak.suspected?.025:v.dynamicDb>15?.05:.075}
    return {version:3,overlapBackingMinusVocalDb:relative,windows,delta,limited:delta!==relative,vocal:v,backing:b,bleed:leak,edit}
  }}
}
module.exports={assistant}
