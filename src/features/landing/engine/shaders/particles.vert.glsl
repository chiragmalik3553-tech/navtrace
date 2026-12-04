// NavTrace landing — particle vertex shader.
// Every particle carries two random seed vectors (aSeed, aSeed2). Each of the 7
// formations is a pure function of those seeds + time, so morphing is just
// shape(uFrom) -> shape(uTo) interpolation on the GPU. No CPU buffer updates.
//
// snoise(): 3D simplex noise from "webgl-noise" by Ian McEwan, Stefan Gustavson
// (Ashima Arts). MIT License. https://github.com/ashima/webgl-noise

attribute vec4 aSeed; attribute vec4 aSeed2;
uniform float uTime,uFrom,uTo,uT,uSize,uPixel,uLayout,uIntro,uHalo,uFlow,uHalfW,uCamZ;
uniform vec3 uBlue,uLBlue,uOrange,uRed,uViolet;
varying vec3 vCol; varying float vAlpha;
const vec3 WHITE=vec3(0.96,0.96,0.98);
const float PI=3.14159265; const float TAU=6.2831853;
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
vec3 rx(vec3 p,float a){p.yz=rot(a)*p.yz;return p;}
vec3 ry(vec3 p,float a){p.xz=rot(a)*p.xz;return p;}
vec3 rz(vec3 p,float a){p.xy=rot(a)*p.xy;return p;}

// k: 0 Origin sphere | 1 Branching helix | 2 Time wave | 3 Verified globe
//    4 Twin orbits (fork) | 5 Vortex | 6 Galaxy
vec3 shape(float k, vec4 s, vec4 q, out vec3 col, out float al){
  float t=uTime; vec3 p=vec3(0.0); col=WHITE; al=1.0;
  if(k<0.5){
    float lines=84.0; float ln=floor(s.x*lines);
    float phi=(ln+0.5)/lines*PI; float th=s.y*TAU;
    vec3 d=vec3(sin(phi)*cos(th),sin(phi)*sin(th),cos(phi));
    float n=snoise(d*1.3+vec3(0.0,t*0.09,t*0.13));
    float n2=snoise(d*3.2+vec3(t*0.17,ln*0.02,0.0));
    float r=1.85*(1.0+0.12*n+0.05*n2+0.025*sin(t*0.6))+0.014*sin(th*26.0+ln*0.8+t*1.1)+(q.x-0.5)*0.025;
    p=d*r; p=rz(p,t*0.035); p=ry(p,0.18*sin(t*0.13)); p=rx(p,0.12*cos(t*0.11));
    float g=smoothstep(-1.6,1.6,p.y*0.85+p.x*0.55+n*0.35);
    col=mix(uBlue,uLBlue,smoothstep(0.0,0.25,g)*0.6);
    col=mix(col,uViolet,smoothstep(0.3,0.5,g));
    col=mix(col,uOrange,smoothstep(0.5,0.72,g));
    col=mix(col,uRed,smoothstep(0.8,1.0,g)*0.7);
    al=smoothstep(0.5,1.0,sin(phi))*(0.45+0.55*q.y);
  } else if(k<1.5){
    float y=mix(-3.0,3.0,s.x);
    float st=floor(s.y*8.0);
    float b0=mod(st,2.0); float b1=mod(floor(st*0.5),2.0); float b2=floor(st*0.25);
    float d1=smoothstep(-1.4,-0.2,y); float d2=smoothstep(0.5,1.7,y);
    float off=b0*PI+d1*(b1-0.5)*1.4+d2*(b2-0.5)*0.75;
    float R=0.42+0.2*d1+0.22*d2+0.04*sin(y*2.0+t);
    float a=y*1.8+off+t*0.45;
    float rr=R+(q.x-0.5)*0.09;
    p=vec3(cos(a)*rr,y+(q.y-0.5)*0.05,sin(a)*rr);
    if(q.z<0.13 && y<-0.7){
      float yq=floor(y*5.0+0.5)/5.0; float aa=yq*1.8+t*0.45; float R0=0.42+0.04*sin(yq*2.0+t);
      vec3 A=vec3(cos(aa)*R0,yq,sin(aa)*R0);
      p=mix(A,vec3(-A.x,A.y,-A.z),s.z)+(vec3(q.y,q.w,q.x)-0.5)*0.02;
    }
    if(q.w>0.9){ p+=normalize(vec3(q.x,q.y,s.z)-0.5+0.001)*(0.12+0.5*q.z); }
    p=rz(p,0.1);
    col=mix(uLBlue,uBlue,s.z*0.7);
    col=mix(col,WHITE,0.35*q.y*q.y);
    col=mix(col,uViolet,d1*b1*0.55);
    col=mix(col,uOrange,d2*b2*0.85);
    al=0.5+0.5*s.w;
  } else if(k<2.5){
    float rows=110.0; float row=floor(s.y*rows)/rows;
    float W=13.0;
    float x=mod(s.x*W+uFlow,W)-W*0.5;
    float z=(row-0.5)*7.0;
    float h=0.45*snoise(vec3(x*0.22,z*0.3,t*0.05))+0.22*snoise(vec3(x*0.6,z*0.7,t*0.09+3.0))+0.16*sin(x*0.5+z*0.35+t*0.3);
    p=vec3(x,-1.25+h,z-0.5);
    p=ry(p,-0.28);
    float g=smoothstep(-4.5,4.5,x);
    col=mix(uBlue,uLBlue,0.4);
    col=mix(col,uViolet,smoothstep(0.35,0.6,g));
    col=mix(col,uOrange,smoothstep(0.6,0.95,g));
    float ridge=smoothstep(-0.2,0.6,h);
    col=mix(col,WHITE,ridge*0.25);
    al=(0.25+0.75*ridge)*smoothstep(0.0,1.6,W*0.5-abs(x))*mix(0.35,1.0,smoothstep(-3.5,2.0,z));
  } else if(k<3.5){
    float R=1.5;
    if(s.w<0.55){
      float M=900.0; float i=floor(s.x*M);
      float yy=1.0-2.0*(i+0.5)/M; float rr=sqrt(1.0-yy*yy); float ph=i*2.39996323;
      p=vec3(cos(ph)*rr,yy,sin(ph)*rr)*R+(vec3(s.y,s.z,q.x)-0.5)*0.03;
      col=mix(WHITE,uLBlue,0.35); al=0.85;
    } else if(s.w<0.78){
      float m=floor(s.x*12.0); float ang=m/12.0*PI; float th=s.y*TAU;
      p=vec3(cos(th)*cos(ang),sin(th),cos(th)*sin(ang))*R;
      col=mix(uBlue,uLBlue,0.5); al=0.4;
    } else if(s.w<0.94){
      float l=floor(s.x*9.0); float yy=-0.8+l*0.2; float rr=sqrt(1.0-yy*yy); float th=s.y*TAU;
      p=vec3(cos(th)*rr,yy,sin(th)*rr)*R;
      col=mix(uViolet,uLBlue,0.5); al=0.4;
    } else {
      float th=s.y*TAU+t*0.3;
      p=vec3(cos(th)*2.1,(q.x-0.5)*0.03,sin(th)*2.1);
      p=rz(p,0.4);
      col=mix(uOrange,uRed,q.y); al=0.7;
    }
    p=ry(p,t*0.15); p=rx(p,0.35);
    p.x+=min(1.9,uHalfW*0.38)*uLayout;
  } else if(k<4.5){
    float sys=step(0.5,q.w); float side=sys*2.0-1.0;
    vec3 c=mix(vec3(0.0,side*1.25,0.0),vec3(side*min(2.05,uHalfW*0.44),-0.25,0.0),uLayout);
    if(s.z<0.12){
      float u=s.x;
      vec3 P0=vec3(0.0,-3.4,0.6); vec3 P1=vec3(0.0,-1.0,0.3);
      p=mix(mix(P0,P1,u),mix(P1,c,u),u)+(vec3(q.x,q.y,s.w)-0.5)*0.07;
      col=mix(uViolet,sys>0.5?uOrange:uLBlue,smoothstep(0.3,0.9,u)); al=0.55;
    } else {
      float r=0.16+pow(s.x,0.8)*1.3;
      float a=s.y*TAU+t*0.55/(r+0.25)*(0.8+0.4*sys);
      a+=log(r)*1.4*side;
      p=vec3(cos(a)*r,(q.x-0.5)*0.07*(1.6-r),sin(a)*r);
      p=rx(p,1.12+side*0.12); p=rz(p,side*0.22);
      p+=c;
      col=sys>0.5?mix(uOrange,uRed,s.x):mix(uLBlue,uBlue,s.x);
      col=mix(WHITE,col,smoothstep(0.1,0.6,r));
      al=0.35+0.65*(1.0-s.x);
    }
  } else if(k<5.5){
    if(s.w>0.8){
      p=(vec3(s.x,s.y,q.x)-0.5)*vec3(15.0,10.0,6.0)+vec3(0.0,0.0,-1.0);
      col=mix(WHITE,uLBlue,q.y*0.4); al=0.3+0.4*q.z;
    } else {
      float r=0.85+5.0*s.x*s.x;
      float a=s.y*TAU+t*0.9/r+log(r)*1.6;
      float z=-1.6*exp(-(r-0.85)*1.1)-0.6+(q.x-0.5)*0.15;
      p=vec3(cos(a)*r,sin(a)*r,z);
      float g=smoothstep(-1.6,1.6,p.x);
      col=mix(uBlue,uOrange,g);
      col=mix(col,uViolet,0.4*(1.0-abs(g-0.5)*2.0));
      col=mix(WHITE,col,0.25+0.75*smoothstep(0.85,2.2,r));
      al=0.15+0.65*smoothstep(6.0,1.5,r);
    }
  } else {
    if(q.w<0.16){
      vec3 v=vec3(s.x,s.y,q.x)-0.5;
      p=normalize(v+0.0001)*pow(length(v)*2.0,2.0)*0.42; p.y*=0.55;
      float l=length(v)*2.0;
      col=mix(WHITE,uOrange,smoothstep(0.1,0.7,l)); col=mix(col,uRed,smoothstep(0.7,1.0,l)*0.6);
      al=0.9;
    } else {
      float r=0.22+pow(s.x,1.3)*2.9;
      float arm=floor(q.y*2.0)*PI;
      float sp=s.y-0.5; sp=sp*sp*sp*8.0;
      float a=arm+log(r)*2.6+sp*1.1-t*0.28/(r+0.4);
      p=vec3(cos(a)*r,(q.x-0.5)*0.08*(1.0+r*0.3),sin(a)*r);
      col=mix(uOrange,uViolet,smoothstep(0.3,1.1,r));
      col=mix(col,uBlue,smoothstep(1.1,2.5,r));
      col=mix(col,WHITE,0.18);
      al=0.3+0.7*exp(-r*0.55);
    }
    p=rx(p,0.32); p=rz(p,-0.06); p.y-=0.12;
  }
  return p;
}
// Mid-point used only for the Origin -> Branches morph (the "hourglass" pinch).
vec3 hourglass(vec4 s){
  float y=mix(-2.8,2.8,floor(s.x*90.0)/90.0);
  float r=0.22+1.6*pow(abs(y)/2.8,1.4);
  float a=s.y*TAU+uTime*0.3;
  return vec3(cos(a)*r,y,sin(a)*r);
}
void main(){
  vec4 s=aSeed; vec4 q=aSeed2;
  vec3 cA; float aA;
  vec3 A=shape(uFrom,s,q,cA,aA);
  vec3 p=A; vec3 col=cA; float al=aA;
  if(uT>0.0001){
    vec3 cB; float aB;
    vec3 B=shape(uTo,s,q,cB,aB);
    float d=fract(q.z*3.17+s.x*0.5);
    float tt=clamp((uT-d*0.3)/0.7,0.0,1.0);
    tt=tt<0.5?4.0*tt*tt*tt:1.0-pow(-2.0*tt+2.0,3.0)*0.5;
    p=mix(A,B,tt); col=mix(cA,cB,tt); al=mix(aA,aB,tt);
    float bump=4.0*tt*(1.0-tt);
    if(bump>0.0){
      vec3 off;
      if(uFrom<0.5){ off=hourglass(s)-(A+B)*0.5; }
      else if(uTo>2.5 && uTo<3.5){
        off=(vec3(fract(s.y*5.1+q.x),fract(s.x*7.3+q.y),fract(s.w*3.9+q.z))-0.5)*vec3(10.0,7.0,6.0);
        off+=vec3(snoise(A*2.0+uTime),snoise(B*2.0-uTime),0.0)*0.25;
        col=mix(col,WHITE,bump*0.3);
      } else {
        vec3 w=vec3(snoise(A*0.4+s.xyz*3.0),snoise(B*0.4+s.yzx*3.0+7.1),snoise(A*0.3+B*0.3+13.7));
        off=w*1.3;
      }
      p+=off*bump;
    }
  }
  float e=clamp((uIntro-q.z*0.35)/0.65,0.0,1.0); e=1.0-pow(1.0-e,3.0);
  p=mix(p*0.04,p,e);
  vec4 mv=modelViewMatrix*vec4(p,1.0);
  gl_Position=projectionMatrix*mv;
  float dz=-mv.z;
  float sz=uSize*(0.55+0.9*fract(s.w*9.7));
  float ps=sz*uPixel*(uCamZ*0.86/max(dz,0.1));
  if(uHalo>0.5) ps*=7.0;
  gl_PointSize=min(ps,72.0);
  vCol=col;
  vAlpha=al*e*smoothstep(0.6,2.5,dz);
}
