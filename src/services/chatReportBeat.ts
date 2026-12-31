// 《23:00》的节拍与编曲：全部是不碰 DOM、不碰 AudioContext 的纯函数，页面和测试跑同一份源码。
// 时间单位是秒，位置单位是拍；一小节 4 拍、16 个十六分音符。脚本里不用模板字符串，方便放进 String.raw。

export const vinylBeatSource = String.raw`
function createBeat(){
  var SWING=.16;
  // 每小节一个和弦：[根音半音, 和弦内音]。四套都是深夜 lo-fi / city pop 常用的七和弦进行。
  var MAJ7=[0,4,7,11],MIN7=[0,3,7,10],DOM7=[0,4,7,10];
  var PROG=[
    [[0,MAJ7],[9,MIN7],[2,MIN7],[7,DOM7]],
    [[5,MAJ7],[4,MIN7],[2,MIN7],[7,DOM7]],
    [[2,MIN7],[7,DOM7],[0,MAJ7],[9,MIN7]],
    [[5,MAJ7],[7,DOM7],[4,MIN7],[9,MIN7]]
  ];
  var KEYS=[-3,-1,0,2,4],PENTA=[0,2,4,7,9];
  function hash(s){var x=2166136261;s=String(s);for(var i=0;i<s.length;i++)x=Math.imul(x^s.charCodeAt(i),16777619);return x>>>0}
  function beatTime(t0,bpm,n){return t0+n*60/bpm}
  function beatPos(t0,bpm,t){return(t-t0)*bpm/60}
  /** 不早于 pos 的下一个整 unit 拍；恰好落在格子上就用这一格。 */
  function nextGrid(pos,unit){unit=unit||1;return Math.ceil((pos-1e-6)/unit)*unit}
  /** 第 step 个十六分音符的时刻，偶数位不动、奇数位往后摇。 */
  function stepTime(t0,bpm,step){return t0+(step+(step%2?SWING:0))*15/bpm}
  /** 沉默多久换成几拍休止：半小时以内不停，六小时以内两拍，更久四拍。 */
  function restBeats(gapSeconds){return gapSeconds==null||gapSeconds<1800?0:gapSeconds<21600?2:4}
  /** 一句占几拍：文字按字数（每拍三个字，凑成偶数拍，2 到 16 拍），通话是八拍间奏，其余媒体四拍。 */
  function holdBeats(type,chars){
    if(type==="text"||type==="unknown"){var b=Math.ceil((chars||0)/3);b=b<2?2:b>16?16:b;return b+b%2}
    return type==="system"?2:type==="call"?8:4;
  }
  /** 逐字扫亮的比例 0..1：跟着拍子匀速往前扫，第 n 拍正好亮到 n/(hold-1)，留最后一拍整句亮着。 */
  function sweep(hold,pos){
    if(!(pos>0))return 0;
    var v=pos/Math.max(1,hold-1);
    return v>1?1:v;
  }
  /** 一首曲目的调式、进行和种子，同一个名字永远得到同一首。 */
  function variant(name){var h=hash(name);return{prog:h%PROG.length,key:KEYS[(h>>>3)%KEYS.length],seed:h>>>7}}
  /** mode: full 正常 / intro 只有和弦 / rest 休止 / inter 间奏。返回这一格要发声的音符，d 是持续拍数。 */
  function pattern(step,v,mode){
    var bar=Math.floor(step/16),s=step%16,ch=PROG[v.prog][bar%4],root=48+v.key+ch[0],out=[],i;
    var drums=mode==="full"||mode==="inter";
    if(drums&&(s===0||s===10||(s===7&&bar%2===1)))out.push({i:"kick",v:s===0?1:.8,d:.5});
    if(drums&&(s===4||s===12))out.push({i:"snare",v:mode==="inter"?.6:1,d:.25});
    if(mode!=="intro"&&(mode==="rest"?s%4===0:s%2===0||s===15))out.push({i:"hat",v:s%4===0?.9:s===15?.4:.6,d:drums&&s===14?.5:.1});
    if(s===0)for(i=0;i<4;i++)out.push({i:"keys",m:root+12+ch[1][i],v:mode==="rest"?.6:1,d:3.6});
    if(s===10&&mode!=="rest")for(i=1;i<4;i++)out.push({i:"keys",m:root+12+ch[1][i],v:.55,d:1.2});
    if(mode!=="intro"){
      if(s===0)out.push({i:"bass",m:root-12,v:1,d:1.4});
      if(mode!=="rest"&&s===6)out.push({i:"bass",m:root-12,v:.7,d:.8});
      if(mode!=="rest"&&s===10)out.push({i:"bass",m:root-12+(bar%2?12:7),v:.8,d:1});
    }
    var lead=mode==="inter"?[0,3,6,8,11,14]:mode==="full"&&bar%4===3?[8,11,14]:[];
    if(lead.indexOf(s)>=0){var n=hash(v.seed+":"+bar+":"+s);out.push({i:"lead",m:60+v.key+PENTA[n%5]+(n>>>4)%2*12,v:mode==="inter"?1:.7,d:s===14?1.5:.7})}
    return out;
  }
  /** 把单声道采样压成每秒 rate 格的起音强度（能量对数的正向差分）。 */
  function onsetEnvelope(samples,sampleRate,rate){
    var hop=Math.max(1,Math.floor(sampleRate/rate)),n=Math.floor(samples.length/hop),env=new Float32Array(n),prev=0;
    for(var k=0;k<n;k++){var e=0;for(var i=k*hop,end=i+hop;i<end;i++)e+=samples[i]*samples[i];e=Math.log(1+e*50);env[k]=e>prev?e-prev:0;prev=e}
    return env;
  }
  /**
   * 自相关找最强的周期，再找相位。返回 {bpm, offset 第一拍的秒数}，找不到周期时返回 null。
   * ponytail: 整首歌假定恒速，变速或自由节拍的歌会越走越偏；要准就换成逐段跟踪。
   */
  function estimateTempo(env,rate,lo,hi){
    lo=lo||70;hi=hi||160;
    var n=env.length,mean=0,i,lag,a=Math.floor(rate*60/hi),b=Math.ceil(rate*60/lo),ac=[],best=0,bl=0;
    if(n<b*2)return null;
    for(i=0;i<n;i++)mean+=env[i];mean/=n;
    for(lag=a-1;lag<=b+1;lag++){var sum=0;for(i=lag;i<n;i++)sum+=(env[i]-mean)*(env[i-lag]-mean);ac[lag]=sum/(n-lag)}
    for(lag=a;lag<=b;lag++)if(ac[lag]>best){best=ac[lag];bl=lag}
    if(!bl)return null;
    var l=ac[bl-1],r=ac[bl+1],den=l-2*best+r,period=bl+(den?.5*(l-r)/den:0),phase=0,score=-1;
    for(var p=0;p<bl;p++){var q=0;for(var x=p;x<n;x+=period)q+=env[Math.round(x)]||0;if(q>score){score=q;phase=p}}
    return{bpm:60*rate/period,offset:phase/rate};
  }
  return{SWING:SWING,PROG:PROG,hash:hash,beatTime:beatTime,beatPos:beatPos,nextGrid:nextGrid,stepTime:stepTime,restBeats:restBeats,holdBeats:holdBeats,sweep:sweep,
    variant:variant,pattern:pattern,onsetEnvelope:onsetEnvelope,estimateTempo:estimateTempo};
}
`;
