import type {Pose} from "./score";

export function gagPose(p:Pose, action:"rip_icon"|"hammer_crack"|"glass_climb",t:number,a:number) {
  function ramp(start:number,end:number){
    const u=Math.max(0,Math.min(1,(t-start)/(end-start)));
    return u*u*(3-2*u);
  }
  const beat=(i:number,inAt:number,outAt:number,o:number)=>a*(ramp(i,inAt)-ramp(outAt,o));
  p.force=t>0&&t<1?a:0;
  if(action==="rip_icon"){
    p.follow=.72*beat(.348,.42,.456,.553)-.46*beat(.464,.52,.543,.655);
    p.roll=-.052*beat(.17,.31,.362,.42)+.076*beat(.378,.464,.493,.638);
    p.breath=-.78*beat(.102,.254,.362,.481)+.61*beat(.4,.525,.585,.704);
    p.lookUp-=.68*beat(0,.17,.50,.78);
    p.anger=.82*beat(.07,.17,.45,.58);
    p.lean=.6*beat(.05,.18,.38,.5);
    p.blink=beat(.36,.4,.42,.47);
    p.surprise=.95*beat(.44,.55,.66,.8);
    p.tilt=.57*beat(.57,.74,.80,.99);
    p.smile=.87*beat(.68,.84,.90,1);
    p.hand=p.handR=beat(.04,.21,.48,.77);
  }else if(action==="hammer_crack"){
    // The eyes find the target before the hips unwind. The weighted head
    // reaches the pane after the shoulder, then the knees absorb the recoil.
    p.follow=.59*beat(.121,.25,.34,.455)-1.17*beat(.422,.53,.543,.622)
      +.69*beat(.555,.61,.624,.697)-.23*beat(.629,.697,.726,.783);
    p.gripHammer=ramp(.035,.1)-ramp(.87,.967);
    p.turn=.246*(ramp(.01,.25)-ramp(.399,.538))-.45*beat(.431,.542,.577,.746)+.32*beat(.697,.84,.866,.991);
    p.roll=.294*(ramp(.103,.348)-ramp(.395,.53))-.105*beat(.448,.542,.559,.644)+.047*beat(.57,.651,.687,.8);
    p.brace=.16*beat(.01,.114,.164,.32)+.29*beat(.438,.552,.572,.682)+.084*beat(.642,.7,.72,.796);
    p.lean=-.39*(ramp(.115,.312)-ramp(.4,.495))+1.22*beat(.422,.543,.557,.652)-.29*beat(.569,.649,.672,.747);
    p.handR=.47*beat(.13,.32,.39,.519)+.82*beat(.46,.555,.603,.767);
    p.look=.25*beat(.01,.114,.176,.297)+.81*beat(.376,.485,.711,.862)-.46*beat(.74,.852,.89,.988);
    p.lookUp=.54*beat(.17,.309,.366,.491)-.48*beat(.408,.512,.67,.792);
    p.tilt=.736*(ramp(.09,.31)-ramp(.425,.532))+.24*beat(.51,.58,.663,.734)-.39*beat(.69,.814,.883,1);
    p.blink=Math.max(beat(.049,.077,.082,.109),beat(.489,.518,.556,.601),beat(.754,.781,.789,.827));
    p.anger=.57*beat(.206,.392,.473,.559);
    p.surprise=beat(.565,.635,.699,.814);
    p.shy=.55*beat(.741,.853,.884,.985);
    p.blush=.84*beat(.7,.819,.909,1);
    p.smile=.58*beat(.786,.874,.897,.991);
  }else{
    p.follow=.7*beat(.31,.46,.526,.63)-.6*beat(.553,.673,.746,.824);
    p.weight=.53*beat(.02,.182,.26,.374)-.35*beat(.29,.396,.58,.787);
    p.gazeX=.86*beat(.03,.149,.17,.271)-.79*beat(.186,.272,.32,.43);
    p.lookUp=.51*beat(.301,.466,.539,.657)-.32*beat(.687,.751,.813,.937);
    p.hand=beat(.01,.18,.73,.92);
    p.handR=beat(.12,.30,.78,.96);
    p.lean=-1.74*beat(.01,.128,.712,.93);
    p.nod=.472*beat(.02,.148,.738,.923);
    p.inflate=.24*beat(.08,.26,.62,.91);
    p.blink=beat(.17,.20,.23,.27);
    p.surprise=beat(.02,.105,.156,.21);
    p.tilt=.48*beat(.22,.31,.40,.53)-.35*beat(.52,.6,.67,.85);
    p.smile=.86*beat(.36,.53,.72,.9);
    p.winkL=beat(.58,.63,.67,.74);
    p.blush=.79*beat(.2,.4,.7,.93);
    p.lift=.82*beat(.32,.52,.60,.83);
  }
}
