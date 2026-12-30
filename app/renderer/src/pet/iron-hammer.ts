import {
  BufferGeometry, DataTexture, Float32BufferAttribute, Group, Matrix4, Mesh, MeshMatcapMaterial,
  MeshStandardMaterial, LinearFilter, Quaternion, SRGBColorSpace, Vector3, type Object3D,
} from "three";
import {screenPetContact} from "@shared/mibo-screen-effect";
import {motionTrack,pulse,ramp} from "./motion";

// A baked studio reflection, indexed by the view-space normal. Works against an
// arbitrary transparent desktop without sampling the user's screen or an HDR file.
function steel(){
  const size=128, data=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=(x+.5)*2/size-1,v=(y+.5)*2/size-1;
    const z=Math.sqrt(Math.max(0,1-u*u-v*v));
    const band=(x:number,w:number)=>Math.exp(-((x/w)**2));
    const value=48+63*z+29*v+78*band(v+.25*u-.34,.22)
      +73*band(v+.22*u+.64,.092)+60*band(u-.81,.105)
      -49*band(v+.17*u+.27,.16)+42*band(z-.23,.18);
    const at=4*(y*size+x);
    data[at]=Math.min(255,value*.95+5);
    data[at+1]=Math.min(255,value+5);
    data[at+2]=Math.min(255,value*1.035+11);
    data[at+3]=255;
  }
  const map=new DataTexture(data,size,size);
  map.colorSpace=SRGBColorSpace;
  map.magFilter=map.minFilter=LinearFilter;map.needsUpdate=true;
  return new MeshMatcapMaterial({matcap:map,vertexColors:true});
}

const shaftLength=2.37,faceOffset=1.065;
// Revolve a profile along the selected axis. Rounded octagonal sections carry
// the forge flats and transition to a turned striking face.
function forge(){
  const vertices:number[]=[],indices:number[]=[],colors:number[]=[];
  type Section=[along:number,radius:number,light:number];
  function part(profile:Section[],axis:"x"|"y"|"z",shape:number,tint:number[],offset=0,grain=0){
    const N=40;
    for(let j=0;j<profile.length;j++){
      const [s,r,light]=profile[j]!;
      for(let i=0;i<N;i++){
        const k=vertices.length/3,a=i*2*Math.PI/N;
        const flat=Math.cos(Math.PI/8)/Math.cos(a%(Math.PI/4)-Math.PI/8);
        const len=r*(1+shape*(flat-1)),u=Math.cos(a)*len,v=Math.sin(a)*len;
        if(axis==="x")vertices.push(s,shaftLength+u,v);
        if(axis==="y")vertices.push(v*.91,s,u);
        if(axis==="z")vertices.push(u,offset+v,s);
        const f=light*(1+grain*(.65*Math.sin(13*a+s*.7)+.35*Math.cos(7*a-s*.9)));
        colors.push(tint[0]!*f,tint[1]!*f,tint[2]!*f);
        if(j){
          const next=i===N-1?k-N+1:k+1;
          indices.push(k-N,next-N,k,k,next-N,next);
        }
      }
    }
  }
  function mesh(material:MeshMatcapMaterial|MeshStandardMaterial){
    const geo=new BufferGeometry();
    geo.setAttribute("position",new Float32BufferAttribute(vertices,3));
    geo.setAttribute("color",new Float32BufferAttribute(colors,3));
    geo.setIndex(indices.slice());geo.computeVertexNormals();
    vertices.length=indices.length=colors.length=0;
    return new Mesh(geo,material);
  }
  const root=new Group();
  root.name="MiBo mallet";
  const iron=[.62,.665,.74],polish=[1,.98,.93],brass=[1,.60,.23];
  part([[-.94,.001,.7],[-.94,.369,.8],[-.929,.412,1.36],[-.864,.484,1.1],
    [-.69,.485,.87],[-.57,.443,.67],[-.445,.478,.83],[-.353,.525,1],
    [.345,.525,.97],[.437,.487,.95],[.57,.41,.63],[.7,.41,.75],[.78,.45,1]],"x",1,iron);
  part([[.67,.001,.56],[.67,.416,.62],[.73,.47,1.06],[.805,.527,1.1],
    [.83,.54,1.15],[.98,.54,.89],[1.046,.49,1.36],[faceOffset,.456,1.24],
    [faceOffset,.42,1.31],[faceOffset,.407,1.15],[faceOffset,.39,1.33],[faceOffset,.001,1.16]],"x",0,polish);
  // Through-eye wedge, ferrule and the two peened fasteners.
  part([[1.55,.175,.78],[1.582,.2,1.18],[1.67,.202,1.05],[1.7,.19,.67],
    [1.79,.21,.93],[1.91,.225,.64]],"y",0,iron);
  part([[1.554,.171,.64],[1.56,.203,1],[1.622,.204,1.22],[1.63,.195,.75]],"y",0,brass);
  part([[2.8,.18,.74],[2.88,.179,.81],[2.90,.136,1.22],[2.90,.001,1]],"y",0,brass);
  for(const s of [-1,1]){
    const pin:Section[]=[[s*.434,.093,.6],[s*.519,.081,1],[s*.53,.052,1.15],[s*.53,.001,1.1]];
    part(s>0?pin:pin.reverse(),"z",0,brass,shaftLength);
  }
  root.add(mesh(steel()));
  // Tapered hickory, darker wrapped grip, flared butt. Both meshes share a pivot in the fist.
  part([[-.57,.001,.45],[-.57,.106,.66],[-.525,.12,.91],[-.465,.096,1],
    [-.337,.05,.94],[.18,.052,.92],[.58,.091,1],[1.06,.115,1],[1.59,.177,.6],[1.89,.153,.42]],"y",.41,[.58,.253,.07],0,.24);
  for(let i=0;i<7;i++){
    const y=-.422+i*.105;
    part([[y,.058,.66],[y+.014,.066,1.12],[y+.088,.065,.96],[y+.108,.058,.49]],"y",0,[.129,.051,.023]);
  }
  const handle=mesh(new MeshStandardMaterial({vertexColors:true,roughness:.56}));
  root.add(handle);
  return {prop:root,handle};
}

const contact=screenPetContact.fracture;
// Chest-space upper arm and forearm directions. The last three channels are
// the shaft's image-plane sweep, its depth cant and the twist of the iron head.
const backswing=motionTrack([
  [0,    .42,-.86,-.16, -.35,-.62,-.71,  2.65,-.66,.23],
  [.09,  .53,-.64,-.52, -.42,-.34,-.84,  2.42,-.91,.54],
  [.19,  .96,-.37,-.20,  .93, .09,-.39, .71,-.96,.76],
  [.29,  .98, .03,-.19,  .92, .34,-.23, .43,-.79,.88],
  [.365, .98, .105,-.19,  .92, .48,-.29, .39,-.42,.99],
  [.405, .98, .12,-.18,  .91, .48,-.27, .36,-.445,1.02],
]);
// Contact is a hard velocity break. The follow-through belongs to the body;
// the striking face never sails through the plane.
const strike=[.51,-.42,.76, -.45,-.116,.94, 1.826,0,Math.PI/2];
const recovery=motionTrack([
  [contact, ...strike],[contact+.013,...strike],
  [.594, .68,-.48,.51, .08,.22,.94,  1.37,-.29,.97],
  [.66,  .71,-.65,.29, .24,-.19,.91, 1.72,-.35,.91],
  [.732, .73,-.66,.13, .46,-.45,.65, 2.01,-.53,.64],
  [.86,  .68,-.65,-.41,.19,-.6,-.72, 2.49,-.74,.4],
  [.94,  .41,-.84,-.25,-.51,-.63,-.68,2.78,-.76,.19],
  [1,    .42,-.93,0, .44,-.84,.12,  2.78,-.76,.19],
]);

export function hammerRig(stage:Group,hand:Object3D){
  const {prop,handle}=forge();
  const elbow=hand.parent!,arm=elbow.parent!;
  const upper=elbow.position.clone().normalize(),lower=hand.position.clone().normalize();
  const a=new Vector3(),b=new Vector3(),c=new Vector3(),v=new Vector3(),rot=new Quaternion(),inv=new Quaternion();
  const basis=new Matrix4(),values:number[]=[];
  // In the shared bind pose the row of knuckles is diagonal, not local Z.
  // The handle runs from pinky to index. Align it in the palm frame before
  // converting to the moving forearm, so the grip doesn't orbit the wrist.
  const palm=new Vector3(.037,-.276,-.134);
  const knuckles=new Vector3(-.299,-.168,.212).normalize();
  const back=knuckles.clone().cross(new Vector3(.13,-.31,-.113)).normalize();
  const bend=back.clone().cross(knuckles);
  palm.addScaledVector(bend,-.051).addScaledVector(back,-.084);
  const palmFrame=new Quaternion().setFromRotationMatrix(basis.makeBasis(knuckles,bend,back)).invert();
  function animate(t:number,force:number){
    if(t<contact){
      backswing(t,values);
      if(t>.405){
        const s=(t-.405)/(contact-.405);
        // The forearm leads; the head lags the grip, then overtakes it.
        for(let j=0;j<strike.length;j++){
          const w=j<6?s*s*(2.82-1.82*s):s**(j===7?3.3:2.35);
          values[j]=values[j]!+(strike[j]!-values[j]!)*w;
        }
      }
    }else recovery(t,values);
    const grip=pulse(t,0,.117,.873,1);
    rot.setFromUnitVectors(upper,v.fromArray(values,0).normalize());
    arm.quaternion.slerp(rot,grip);
    inv.copy(arm.quaternion).invert();
    rot.setFromUnitVectors(lower,v.fromArray(values,3).normalize().applyQuaternion(inv));
    elbow.quaternion.slerp(rot,grip);
    const swing=values[6]!,cant=values[7]!,twist=values[8]!;
    const x=Math.sin(swing),y=Math.cos(swing),z=Math.sin(cant),r=Math.cos(cant);
    // At impact X is the face normal (+Z camera) and Y follows the handle.
    b.set(x*r,y*r,z);
    a.set(y,-x,0).multiplyScalar(Math.cos(twist)).addScaledVector(v.set(-x*z,-y*z,r),Math.sin(twist));
    c.crossVectors(a,b);
    prop.quaternion.setFromRotationMatrix(basis.makeBasis(a,b,c));
    stage.getWorldQuaternion(inv).invert();
    prop.quaternion.premultiply(inv);
    elbow.getWorldQuaternion(inv).invert();
    // Align the long axis with the finger rows, through the palm.
    const curl=.48+.48*pulse(t,.413,.525,.66,.873);
    a.multiplyScalar(Math.cos(curl)).addScaledVector(c,Math.sin(curl));
    c.crossVectors(b,a);
    rot.setFromRotationMatrix(basis.makeBasis(b,a,c)).multiply(palmFrame).premultiply(inv);
    // Turn the wrist after the elbow has cleared the back. Trying to
    // interpolate the near-opposite pickup vector earlier flips the hand.
    hand.quaternion.slerp(rot,pulse(t,.065,.139,.84,.938));
    prop.position.copy(palm);stage.worldToLocal(hand.localToWorld(prop.position));
    const depth=1.24+.54*ramp(t,.165,.35)-.19*ramp(t,.415,.49)+.082*pulse(t,.46,contact,.55,.598)-.35*ramp(t,.596,.79);
    prop.scale.setScalar(depth*(.83+.17*force)*pulse(t,.054,.147,.823,.934));
    // Foreshorten the head without growing the grip through the fingers.
    handle.scale.x=handle.scale.z=1.44/Math.max(1.08,prop.scale.x);
    prop.visible=prop.scale.x>.001;
  }
  return {prop,animate,contact:()=>prop.localToWorld(new Vector3(faceOffset,shaftLength,0))};
}
