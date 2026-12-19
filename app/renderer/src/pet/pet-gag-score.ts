import type {Pose} from "./score";

export function gagPose(p:Pose, action:"rip_icon"|"hammer_crack"|"glass_climb",t:number,a:number) {
  function ramp(start:number,end:number){
    const u=Math.max(0,Math.min(1,(t-start)/(end-start)));
    return u*u*(3-2*u);
  }
  const beat=(i:number,inAt:number,outAt:number,o:number)=>a*(ramp(i,inAt)-ramp(outAt,o));
  if(action==="rip_icon"){
    p.lookUp-=.68*beat(0,.17,.50,.78);
    p.anger=.82*beat(.07,.17,.45,.58);
    p.lean=.6*beat(.05,.18,.38,.5);
    p.blink=beat(.36,.4,.42,.47);
    p.surprise=.95*beat(.44,.55,.66,.8);
    p.tilt=.57*beat(.57,.74,.80,.99);
    p.smile=.87*beat(.68,.84,.90,1);
    p.hand=p.handR=beat(.04,.21,.48,.77);
  }else if(action==="hammer_crack"){
    p.hand=beat(.02,.16,.53,.83);
    p.look=.56*beat(.03,.19,.41,.53)+.63*beat(.54,.62,.73,.91);
    p.lookUp=.89*beat(.11,.32,.42,.53)-.37*beat(.57,.66,.76,.96);
    p.tilt=-.83*beat(.09,.31,.42,.53)+.45*beat(.53,.59,.66,.79);
    p.lean=-.43*beat(.14,.32,.415,.49)+beat(.45,.53,.555,.67);
    p.blink=beat(.475,.515,.554,.605);
    p.surprise=beat(.56,.64,.74,.91);
    p.handR=.7*beat(.45,.57,.66,.81);
    p.shy=.74*beat(.69,.79,.84,1);
    p.blush=.88*beat(.65,.8,.89,1);
  }else{
    p.hand=beat(.01,.18,.73,.92);
    p.handR=beat(.12,.30,.78,.96);
    p.lean=.78*beat(.075,.28,.66,.92);
    p.inflate=.92*beat(.08,.26,.62,.91);
    p.blink=beat(.17,.20,.23,.27);
    p.surprise=beat(.02,.105,.156,.21);
    p.tilt=.48*beat(.22,.31,.40,.53)-.35*beat(.52,.6,.67,.85);
    p.smile=.86*beat(.36,.53,.72,.9);
    p.winkL=beat(.58,.63,.67,.74);
    p.blush=.79*beat(.2,.4,.7,.93);
    p.lift=.82*beat(.32,.52,.60,.83);
  }
}
