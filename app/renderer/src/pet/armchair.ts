import {
  BufferGeometry,CatmullRomCurve3,Color,CylinderGeometry,Float32BufferAttribute,
  Mesh,MeshStandardMaterial,SphereGeometry,TubeGeometry,Vector3,
} from "three";
import {RoundedBoxGeometry} from "three/addons/geometries/RoundedBoxGeometry.js";

// Build on first use. Fixed upholstery, piping, walnut and ferrules share a
// vertex-colour mesh. Deform the back before computing its fitted piping.
export function armchair(){
  const positions:number[]=[],colors:number[]=[],indices:number[]=[],normals:number[]=[];
  const color=new Color(),v=new Vector3(),n=new Vector3();
  function part(geo:BufferGeometry,tint:number,x=0,y=0,z=0){
    const start=positions.length/3;
    color.setHex(tint);
    const a=geo.getAttribute("position"),b=geo.getAttribute("normal");
    for(let i=0;i<a.count;i++){
      v.fromBufferAttribute(a,i);
      n.fromBufferAttribute(b,i);
      positions.push(x+v.x,y+v.y,z+v.z);
      normals.push(n.x,n.y,n.z);
      const exposure=.921+.073*n.y+.042*n.z+.031*Math.sin(v.x*48.1+v.y*9);
      colors.push(color.r*exposure,color.g*exposure,color.b*exposure);
    }
    const ix=geo.index;
    for(let i=0;i<(ix?.count??a.count);i++)indices.push(start+(ix?ix.getX(i):i));
    geo.dispose();
  }
  const wood=0x864b32,walnut=0x643521,brass=0xdda256,cushion=0x468481,welt=0xa3cdc0;
  function tube(points:Vector3[],radius:number,tint:number,closed=false){
    part(new TubeGeometry(new CatmullRomCurve3(points,closed),points.length*2,radius,6,closed),tint);
  }
  // Seat and turned apron.
  part(new RoundedBoxGeometry(4.27,.25,3.22,2,.122),wood,0,1.49,0);
  part(new RoundedBoxGeometry(4.26,.42,3.35,3,.202),cushion,0,1.768,0);
  const outline=(height:number,x:number,z:number)=>Array.from({length:32},(_,i)=>{
    const a=i*Math.PI/16;
    const corner=(q:number)=>Math.sign(q)*Math.pow(Math.abs(q),.31);
    return new Vector3(x*corner(Math.sin(a)),height,z*corner(Math.cos(a)));
  });
  tube(outline(1.76,2.131,1.68),.026,welt,true);
  tube(outline(1.445,2.117,1.60),.027,brass,true);

  function back(x:number,y:number,z:number){
    // The wrap bends towards the elbows, with a slight rake behind the neck.
    return new Vector3(x,3.53+y-.123*x*x,-1.54+z+.102*x*x-.087*y);
  }
  function panel(w:number,h:number,d:number,offset:number,tint:number){
    const geo=new RoundedBoxGeometry(w,h,d,4,d*.47),a=geo.getAttribute("position");
    for(let i=0;i<a.count;i++){
      const p=back(a.getX(i),a.getY(i),a.getZ(i)+offset);
      a.setXYZ(i,p.x,p.y,p.z);
    }
    geo.computeVertexNormals();
    part(geo,tint);
  }
  panel(4.38,3.98,.48,-.157,walnut);
  panel(4.19,3.79,.57,.09,0x356c6c);
  const line=Array.from({length:44},(_,i)=>{
    const a=i*Math.PI/22;
    const q=(x:number)=>Math.sign(x)*Math.abs(x)**.45;
    return back(q(Math.cos(a))*2.01,q(Math.sin(a))*1.823,.315);
  });
  tube(line,.035,welt,true);
  for(let i=-2;i<=2;i++){
    const p=back(i*.766,1.17-(i%2===0?.31:0),.39);
    part(new SphereGeometry(.079,10,6).scale(1,1,.58),brass,p.x,p.y,p.z);
  }
  for(const side of [-1,1]){
    for(const end of [-1,1]){
      const x=1.788*side,z=1.271*end;
      part(new CylinderGeometry(.162,.105,1.35,12).rotateZ(.074*side).rotateX(-.052*end),wood,x,.802,z);
      part(new CylinderGeometry(.117,.099,.186,12),brass,x+.049*side,.094,z+.033*end);
      part(new CylinderGeometry(.184,.166,.087,12),brass,x-.035*side,1.265,z-.024*end);
      part(new CylinderGeometry(.175,.132,1.03,12),walnut,2.009*side,2.135,end*1.091);
    }
    const arm=new RoundedBoxGeometry(.52,.428,2.99,3,.207).rotateX(.072);
    part(arm,0x4c8b86,side*2.049,2.734,.034);
    const seams=outline(2.73,.26,1.487);
    for(const p of seams){p.x+=side*2.049;p.y-=.072*p.z;p.z+=.034;}
    tube(seams,.024,welt,true);
    part(new SphereGeometry(.083,12,8).scale(1,1,.48),brass,side*2.049,2.635,1.528);
  }
  const geo=new BufferGeometry();
  geo.setAttribute("position",new Float32BufferAttribute(positions,3));
  geo.setAttribute("normal",new Float32BufferAttribute(normals,3));
  geo.setAttribute("color",new Float32BufferAttribute(colors,3));
  geo.setIndex(indices);
  const mesh=new Mesh(geo,new MeshStandardMaterial({vertexColors:true,roughness:.71}));
  mesh.name="MiBo reading chair";
  return mesh;
}
