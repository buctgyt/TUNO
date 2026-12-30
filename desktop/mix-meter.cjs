// BS.1770 stereo K-weighting at 48 kHz, 400 ms windows stepped by 100 ms.
// Fixed histogram (0.1 LU) for the relative gate keeps memory independent of duration.
function biquad(b,a) {
  let z1=0,z2=0
  return v=>{const y=b[0]*v+z1;z1=b[1]*v-a[0]*y+z2;z2=b[2]*v-a[1]*y;return y}
}
function loudness() {
  const filters=[0,1].map(()=>[
    biquad([1.53512486,-2.69169619,1.19839281],[-1.69065929,.73248077]),
    biquad([1,-2,1],[-1.99004745,.99007225])])
  const energy=new Float64Array(1001), count=new Uint32Array(1001), chunks=new Float64Array(4)
  const shortRing=new Float64Array(30),shortHist=new Uint32Array(121)
  let shortSum=0
  let samples=0,sum=0,steps=0
  return {push(block){
    for(let i=0;i<block.length;i+=2){
      for(let c=0;c<2;c++){const [a,b]=filters[c],v=b(a(block[i+c]));sum+=v*v}
      if(++samples===4800){
        const slot=steps%30; shortSum+=sum/4800-shortRing[slot];shortRing[slot]=sum/4800
        if(steps>=29)shortHist[Math.max(0,Math.min(120,Math.round(99.309+10*Math.log10(Math.max(1e-15,shortSum/30)))))]++
        chunks[steps%4]=sum/4800; steps++; sum=0;samples=0
        if(steps<4) continue
        const e=(chunks[0]+chunks[1]+chunks[2]+chunks[3])/4
        const lu=-.691+10*Math.log10(e)
        if(lu>=-70){const bin=Math.min(1000,Math.floor((lu+70)*10));energy[bin]+=e;count[bin]++}
      }
    }
  },shortTerm(){const n=shortHist.reduce((a,b)=>a+b,0);let sum=0;for(let i=0;n&&i<shortHist.length;i++){sum+=shortHist[i];if(sum>=n/2)return i-100}return null},result(){
    const gated=lo=>{
      let e=0,n=0
      for(let i=lo;i<count.length;i++){e+=energy[i];n+=count[i]}
      return n?-.691+10*Math.log10(e/n):null
    }
    const absolute=gated(0)
    return absolute===null?null:gated(Math.max(0,Math.round((absolute+60)*10)))
  }}
}
// Screen for repeated, delayed copies of backing transients. Correlation alone
// cannot distinguish acoustic bleed from a deliberately duplicated signal.
function bleedMeter(){
  const a=new Float32Array(512), b=new Float32Array(512)
  let step=0,pos=0,sa=0,sb=0,pa=0,pb=0,windows=0,hits=0,lastLag=null,consistent=0,maxRun=0
  return {push(back,mic){
    for(let i=0;i<back.length;i+=2){
      sa+=(back[i]+back[i+1])*.5;sb+=mic[i]
      if(++step<48) continue
      step=0;a[pos]=(sa-pa)/48;b[pos]=(sb-pb)/48;pa=sa;pb=sb;sa=0;sb=0
      if(++pos<512) continue
      pos=0
      let best=0,lag=0
      for(let d=0;d<=100;d+=1){
        let aa=0,bb=0,ab=0
        for(let n=100;n<512;n+=2){const x=a[n-d],y=b[n];aa+=x*x;bb+=y*y;ab+=x*y}
        const r=aa>.0002 && bb>.000002?Math.abs(ab)/Math.sqrt(aa*bb):0
        if(r>best){best=r;lag=d}
      }
      windows++
      if(best>.82){hits++;consistent=lastLag!==null && Math.abs(lag-lastLag)<=2?consistent+1:1;lastLag=lag}
      else {consistent=0;lastLag=null}
      maxRun=Math.max(maxRun,consistent)
    }
  },result:()=>({windows,hits,maxRun,suspected:maxRun>=3})}
}
module.exports={loudness,bleedMeter}
