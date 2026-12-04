// NavTrace landing — particle fragment shader.
// uHalo = 0: crisp soft-edged dot (main pass).
// uHalo = 1: wide, very faint gaussian (glow pass, ~12% of particles at 7x size).
uniform float uHalo,uGain;
varying vec3 vCol; varying float vAlpha;
void main(){
  vec2 c=gl_PointCoord-0.5; float d=dot(c,c);
  float a=uHalo>0.5?exp(-d*18.0)*0.06:smoothstep(0.25,0.02,d);
  if(a<0.002) discard;
  gl_FragColor=vec4(vCol,a*vAlpha*uGain);
}
