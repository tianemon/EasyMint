import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Vector3,
  type Object3D,
} from "three";

// Bake the hand-held arrangement into a single vertex-coloured draw call on first use.
// +Y follows the stem. The origin is the grip, rather than the centre of the flower.
function flowers(bunch:boolean){
  const xyz:number[]=[],rgb:number[]=[],faces:number[]=[];
  const tau=Math.PI*2;
  function surface(n:number,m:number,base:number,edge:number,point:(u:number,v:number)=>Vector3){
    const a=new Color(base),b=new Color(edge);
    for(let j=0;j<=m;j++){
      const v=j/m,c=a.clone().lerp(b,v*v);
      for(let i=0;i<=n;i++){
        const k=xyz.length/3,p=point(i/n,v);
        xyz.push(p.x,p.y,p.z);rgb.push(c.r,c.g,c.b);
        if(i&&j)faces.push(k-n-2,k-n-1,k,k,k-1,k-n-2);
      }
    }
  }
  function cone(y:number,h:number,r:number,R:number,base:number,edge:number,fold=0){
    surface(40,3,base,edge,(u,v)=>{
      const angle=u*tau,ruffle=fold*v*Math.cos(5*angle);
      const radius=r+(R-r)*v+ruffle*.35;
      return new Vector3(radius*Math.sin(angle),y+h*v+ruffle,radius*Math.cos(angle));
    });
  }
  function bloom(x:number,y:number,z:number,size:number,light=false){
    // Nested scalloped cups spiral inward. Flare the outside lip and tip the open face toward the viewer.
    for(let ring=0;ring<4;ring++){
      const count=6-ring;
      for(let i=0;i<count;i++){
        const offset=i*tau/count+ring*1.72+x;
        surface(8,5,light?0xba2954:0x85082d,light?0xffb5b6:ring===3?0xe82947:0xff5060,(u,v)=>{
          const angle=offset+(u-.5)*tau*1.46/count;
          const r=size*(1-ring*.27)*(.13+.72*Math.sin(v*2.08)+.22*v**6+.12*u);
          const height=size*((1.05+ring*.086-.72*(u-.5)**2)*v-.44);
          return new Vector3(r*Math.sin(angle),height,r*Math.cos(angle))
            .applyAxisAngle(upX,.76+ring*.015).add(new Vector3(x,y,z));
        });
      }
    }
  }
  const upX=new Vector3(1,0,0);
  function leaf(x:number,y:number,z:number,w:number,h:number){
    surface(4,8,0x144638,0x7ead54,(u,v)=>{
      const width=.18*Math.sin(Math.PI*v),side=(2*u-1)*width;
      return new Vector3(x+v*w-side*h,y+v*h+side*w,z+.09*v+width*(.5-Math.abs(u-.5)));
    });
  }
  if(!bunch){
    cone(-.67,2.04,.035,.053,0x155333,0x488744);
    leaf(0,.43,0,-.58,.45);leaf(0,.71,0,.55,.35);
    cone(1.14,.31,.055,.29,0x255738,0x58984d,.086);
    leaf(0,1.16,-.04,-.35,.3);
    leaf(0,1.16,-.04,.36,.32);
    bloom(0,1.52,0,.615);
  }else{
    cone(-.63,.7,.31,.14,0xc79781,0xffe1bd,.018);
    cone(0,1.18,.14,1,0xbe856b,0xffe1bd,.16);
    cone(.52,.76,.53,1.12,0xebc9a2,0xfff4d8,.14);
    cone(.81,.4,.78,1.116,0xffebcc,0xfff8ed,.17);
    for(let j=0;j<7;j++){
      const theta=j*tau/7;
      leaf(.57*Math.cos(theta),1.2,.55*Math.sin(theta),.65*Math.cos(theta),.46+.29*Math.sin(theta*3));
    }
    for(const s of [-1,1]){
      leaf(.43*s,.85,.51,.78*s,.62);
      leaf(.41*s,1.03,-.2,.32*s,.9);
      bloom(s*.58,1.4,.04,.43,s<0);
      bloom(s*.34,1.24,.6,.4,s>0);
      // Silk bow loops and split tails sit just below the hands.
      surface(14,2,0x9e123a,0xff6b80,(u,v)=>new Vector3(
        s*.42*Math.sin(u*Math.PI),-.14+.11*Math.sin(tau*u)+(v-.5)*.105,.28+.065*Math.cos(u*Math.PI)));
      surface(3,6,0xe23a55,0x9f1738,(u,v)=>new Vector3(s*(v*.32+.13*u),-.14-v*(.58-.14*u),.25+.11*v));
    }
    cone(-.2,.16,.24,.22,0xae113b,0xfe586c);
    bloom(0,1.68,.25,.47);
  }
  const geo=new BufferGeometry();
  geo.setAttribute("position",new Float32BufferAttribute(xyz,3));
  geo.setAttribute("color",new Float32BufferAttribute(rgb,3));
  geo.setIndex(faces);geo.computeVertexNormals();
  const prop=new Mesh(geo,new MeshStandardMaterial({vertexColors:true,side:DoubleSide,roughness:.83}));
  prop.name=bunch?"offer_bouquet":"offer_rose";
  return prop;
}

export function makeRoses(stage:Group,left:Object3D,right:Object3D){
  let rose:Mesh|undefined,bouquet:Mesh|undefined;
  const other=new Vector3();
  const palm=(hand:Object3D,v:Vector3)=>stage.worldToLocal(hand.localToWorld(v.set(0,-.18,.06)));
  return (single:number,both:number,lean:number,follow:number)=>{
    if(rose)rose.visible=false;
    if(bouquet)bouquet.visible=false;
    if(!single&&!both)return;
    const item=both?(bouquet??=flowers(true)):(rose??=flowers(false));
    if(!item.parent)stage.add(item);
    item.visible=true;
    palm(left,item.position);
    if(both)item.position.lerp(palm(right,other),.5);
    const rise=single||both;
    item.rotation.set((both?.34:.086)+.27*lean-.14*follow,
      (both?-.15:.21)*follow,(both?.025:-.48+.25*lean)-.13*follow-.46*(1-rise));
    item.scale.setScalar(single||both);
    item.updateMatrixWorld(true);
  };
}
