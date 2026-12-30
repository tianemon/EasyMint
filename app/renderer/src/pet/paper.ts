import {BufferGeometry,DataTexture,DoubleSide,Float32BufferAttribute,Group,LinearFilter,
  Mesh,MeshStandardMaterial,SRGBColorSpace,Vector3} from "three";
import {screenPetContact} from "@shared/mibo-screen-effect";
import {pulse,ramp} from "./motion";

// A printed landscape tile from synthetic inks. No screenshot or user icon.
function print(){
  const n=128,data=new Uint8Array(n*n*4);
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const x=(i+.5)/n,y=(j+.5)/n,k=(j*n+i)*4;
    const edge=Math.hypot(Math.max(0,Math.abs(x-.5)-.383),Math.max(0,Math.abs(y-.5)-.383));
    const seam=Math.abs(x-.5)<.006;
    let color=0xfff9e9;
    if(x>.092&&x<.908&&y>.235&&y<.913){
      color=y>.64?0x6f97d6:0xa9cced;
      if(Math.hypot(x-.707,y-.742)<.097)color=0xffdb75;
      if(y<.708-.87*Math.abs(x-.36))color=0x426e92;
      if(y<.68-.87*Math.abs(x-.36)&&y>.60)color=0xe9f6ff;
      if(y<.556-.69*Math.abs(x-.666))color=0x358479;
      if(y<.402-.4*Math.abs(x-.379))color=0x235668;
    }else if(y>.115&&y<.164&&x>.108&&x<.654)color=0x69768c;
    else if(Math.hypot(x-.84,y-.14)<.048)color=0xe5985e;
    const grain=(i*41+j*17)%11-5;
    for(let c=0;c<3;c++)data[k+c]=Math.max(0,Math.min(255,((color>>(16-8*c))&255)+grain+(seam?4:0)));
    data[k+3]=edge<.116?255:0;
  }
  const tex=new DataTexture(data,n,n);
  tex.colorSpace=SRGBColorSpace;tex.magFilter=tex.minFilter=LinearFilter;tex.needsUpdate=true;
  return new MeshStandardMaterial({map:tex,side:DoubleSide,roughness:.82,alphaTest:.5});
}

const rows=25,cols=7;
function half(sign:number,material:MeshStandardMaterial){
  const geo=new BufferGeometry();
  const pos=new Float32BufferAttribute(new Float32Array(rows*cols*3),3);
  const uv=new Float32BufferAttribute(new Float32Array(rows*cols*2),2);
  const faces:number[]=[];
  const seam=Array.from({length:rows},(_,i)=>.039*Math.sin(i*2.217)+.026*Math.cos(i*1.24));
  for(let i=0;i<rows;i++)for(let j=0;j<cols;j++){
    const k=i*cols+j;
    uv.setXY(k,.5+(.5*sign*j/(cols-1)+seam[i]!*.5*(1-j/(cols-1))),1-i/(rows-1));
    if(i*j)faces.push(k-cols-1,k-cols,k,k-cols-1,k,k-1);
  }
  geo.setIndex(sign<0?faces:faces.reverse());
  geo.setAttribute("position",pos);
  geo.setAttribute("uv",uv);
  const mesh=new Mesh(geo,material);
  mesh.frustumCulled=false;
  function bend(t:number,tension:number){
    for(let i=0;i<rows;i++){
      const f=i/(rows-1),start=screenPetContact.tear+.071*f;
      const flex=pulse(t,start-.046,start+.012,start+.027,start+.091);
      for(let j=0;j<cols;j++){
        const u=j/(cols-1),hem=1-u;
        const curl=flex*hem*hem;
        pos.setXYZ(i*cols+j,sign*(u-.5)+hem*seam[i]!+sign*curl*.142,
          (.5-f)*1.94+sign*curl*.096,tension*hem*hem*.23+sign*curl*.24);
      }
    }
    pos.needsUpdate=true;
    geo.computeVertexNormals();
  }
  return {mesh,bend};
}

export function paper(){
  const group=new Group(),ink=print();
  const pieces=[half(-1,ink),half(1,ink)];
  for(const {mesh} of pieces)group.add(mesh);
  const seam=new Vector3(),center=new Vector3();
  function animate(t:number,right:Vector3,left:Vector3){
    center.copy(right).lerp(left,.5);
    const tension=pulse(t,.11,.284,.37,.501);
    const split=ramp(t,screenPetContact.tear+.043,.519);
    const size=pulse(t,.03,.175,.755,.929);
    const drop=ramp(t,.545,.9);
    seam.copy(center);seam.y+=.78;seam.z+=.19+tension*.23;
    for(const [i,{mesh,bend}] of pieces.entries()){
      const sign=i?1:-1;
      bend(t,tension);
      const hand=i?left:right;
      mesh.position.copy(center);
      mesh.position.x+=sign*.5*size;
      mesh.position.lerp(hand,split);
      mesh.position.x+=sign*(.57*drop-.118*split);
      mesh.position.y-=drop*drop*(2.52+i*.38);
      mesh.position.z+=.201+.48*drop;
      mesh.rotation.set(.13*tension+drop*2.18,sign*(.23*split+drop*3.35),
        sign*(.26*split+1.88*drop));
      mesh.scale.setScalar(size);
    }
  }
  return {group,animate,contact:()=>group.localToWorld(seam.clone())};
}
