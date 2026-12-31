import bpy, math, sys
from mathutils import Vector as V
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
def lin(h):
    h=h.lstrip('#');c=[int(h[i:i+2],16)/255 for i in(0,2,4)]
    return tuple((x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4) for x in c)+(1,)
_m={}
def mat(name,col,rough=.25,metal=0,coat=0,sss=0,alpha=None,trans=0,emit=0):
    if name in _m:
        try: _m[name].name; return _m[name]
        except ReferenceError: pass
    m=bpy.data.materials.new(name);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF'];i=b.inputs
    i['Base Color'].default_value=lin(col);i['Roughness'].default_value=rough;i['Metallic'].default_value=metal
    i['Coat Weight'].default_value=coat;i['Coat Roughness'].default_value=.06
    if sss:i['Subsurface Weight'].default_value=sss;i['Subsurface Radius'].default_value=(.2,.1,.08)
    if trans:i['Transmission Weight'].default_value=trans;i['IOR'].default_value=1.35
    if emit:i['Emission Color'].default_value=lin(col);i['Emission Strength'].default_value=emit
    _m[name]=m;return m
def gold():
    m=mat('gold','#FFC850',.2,1);i=m.node_tree.nodes['Principled BSDF'].inputs
    i['Emission Color'].default_value=lin('#FF9A1F');i['Emission Strength'].default_value=.07;return m
paint=lambda c:mat('p'+c,c,.32,0,.7)
ink=lambda:mat('ink','#17130F',.3,0,.5)
white=lambda:mat('white','#FFFDF8',.35,0,.5)
def fin(o,m,smooth=True):
    o.data.materials.clear();o.data.materials.append(m)
    if smooth and o.type=='MESH':
        for p in o.data.polygons:p.use_smooth=True
    return o
def box(size,loc=(0,0,0),rot=(0,0,0),r=.1,m=None,seg=10):
    bpy.ops.mesh.primitive_cube_add(size=1,location=loc,rotation=rot);o=bpy.context.object;o.scale=size
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    b=o.modifiers.new('b','BEVEL');b.width=min(r,min(size)*.499);b.segments=seg;b.limit_method='NONE'
    w=o.modifiers.new('w','WEIGHTED_NORMAL');return fin(o,m)
def ball(r,loc,m,scale=(1,1,1),rot=(0,0,0)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40,radius=r,location=loc,rotation=rot);o=bpy.context.object;o.scale=scale;return fin(o,m)
def lathe(prof,loc,m,rot=(0,0,0),n=96,wav=None):
    """prof: [(r,z)] smoothed by catmull-rom"""
    P=[prof[0]]+list(prof)+[prof[-1]];pts=[]
    for i in range(1,len(P)-2):
        for k in range(10):
            t=k/10;q=[]
            for a in(0,1):
                p0,p1,p2,p3=(P[i+j][a] for j in(-1,0,1,2))
                q.append(.5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t*t+(-p0+3*p1-3*p2+p3)*t**3))
            pts.append((max(q[0],0),q[1]))
    pts.append(prof[-1]);vs=[];fs=[]
    for r,z in pts:
        for j in range(n):
            a=2*math.pi*j/n;rr,zz=(r,z) if not wav else wav(r,z,a)
            vs.append((rr*math.cos(a),rr*math.sin(a),zz))
    for i in range(len(pts)-1):
        for j in range(n):fs.append((i*n+j,i*n+(j+1)%n,(i+1)*n+(j+1)%n,(i+1)*n+j))
    me=bpy.data.meshes.new('l');me.from_pydata(vs,[],fs);me.validate();o=bpy.data.objects.new('l',me)
    bpy.context.collection.objects.link(o);o.location=loc;o.rotation_euler=rot
    s=o.modifiers.new('w','WELD');s.merge_threshold=.0005
    return fin(o,m)
def tube(pts,r,m,closed=False,loc=(0,0,0),rot=(0,0,0),radii=None):
    cu=bpy.data.curves.new('t','CURVE');cu.dimensions='3D';cu.bevel_depth=r;cu.bevel_resolution=10;cu.resolution_u=24;cu.use_fill_caps=True
    s=cu.splines.new('BEZIER');s.bezier_points.add(len(pts)-1)
    for i,(b,p) in enumerate(zip(s.bezier_points,pts)):
        b.co=p;b.handle_left_type=b.handle_right_type='AUTO'
        if radii:b.radius=radii[i]
    s.use_cyclic_u=closed;o=bpy.data.objects.new('t',cu);bpy.context.collection.objects.link(o);o.location=loc;o.rotation_euler=rot
    cu.materials.append(m)
    if not closed:
        for k in(0,-1):
            p=V(pts[k]);b=ball(r*(radii[k] if radii else 1),(0,0,0),m);b.parent=o;b.location=p
    return o
def handles(x,z,h=1.0,w=.5,y=0,r=.095):
    """the pair of cup ears every trophy wears"""
    for s in(-1,1):
        tube([(s*(x-.12),y,z+h*.42),(s*(x+w*.62),y,z+h*.5),(s*(x+w),y,z+h*.16),(s*(x+w*.6),y,z-h*.3),(s*(x-.12),y,z-h*.42)],r,gold(),radii=[1,1.05,1.15,1.05,1])
def base():
    box((1.62,1.05,.62),(0,0,.31),r=.17,m=white())
    lathe([(.0,0),(.5,0),(.52,.03),(.47,.09),(.22,.17),(.155,.28),(.2,.38),(.34,.44),(.36,.49),(.0,.5)],(0,0,.61),gold())
TOP=1.09
def stage(px=(1000,1100),samples=64,cz=1.87,dist=16,scale=3.85,rx=5):
    sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=samples;sc.cycles.use_denoising=True;sc.cycles.max_bounces=8
    sc.render.film_transparent=True;sc.render.resolution_x,sc.render.resolution_y=px
    sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA'
    for v in('Khronos PBR Neutral','Standard'):
        try:sc.view_settings.view_transform=v;break
        except TypeError:pass
    a=math.radians(rx);cam=bpy.data.cameras.new('c');co=bpy.data.objects.new('c',cam);sc.collection.objects.link(co)
    co.location=(0,-dist*math.cos(a),cz+dist*math.sin(a));co.rotation_euler=(math.pi/2-a,0,0);cam.sensor_fit='VERTICAL'
    cam.angle=2*math.atan(scale/2/dist);sc.camera=co
    w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;nt=w.node_tree;n=nt.nodes;n.clear();L=nt.links.new
    tc=n.new('ShaderNodeTexCoord');mp=n.new('ShaderNodeSeparateXYZ');cr=n.new('ShaderNodeValToRGB');mr=n.new('ShaderNodeMapRange');bg=n.new('ShaderNodeBackground');out=n.new('ShaderNodeOutputWorld')
    mr.inputs['From Min'].default_value=-1;L(tc.outputs['Generated'],mp.inputs[0]);L(mp.outputs['Z'],mr.inputs['Value']);L(mr.outputs[0],cr.inputs[0]);L(cr.outputs[0],bg.inputs[0]);L(bg.outputs[0],out.inputs[0])
    e=cr.color_ramp.elements;e[0].position=.0;e[0].color=(.95,.8,.6,1);e[1].position=1;e[1].color=(1,1,1,1)
    for p,c in((.44,(1,.92,.78,1)),(.5,(.6,.5,.4,1)),(.62,(.95,.95,.95,1))):
        x=e.new(p);x.color=c
    bg.inputs[1].default_value=.66
    def area(loc,size,power,tgt=(0,0,1.8),col=(1,1,1)):
        l=bpy.data.lights.new('a','AREA');l.shape='RECTANGLE';l.size,l.size_y=size;l.energy=power;l.color=col;o=bpy.data.objects.new('a',l);sc.collection.objects.link(o)
        o.location=loc;o.rotation_euler=(V(tgt)-V(loc)).to_track_quat('-Z','Y').to_euler()
    area((-4.5,-5,6),(3,4),420);area((5,-3,3.5),(1.2,5),190);area((0,3.5,6),(5,2),230);area((-1,-8,1),(5,1),50)

from shapely.geometry import Polygon
from shapely import affinity
def slab(poly,d,m,loc=(0,0,0),rot=(0,0,0),r=.05,rnd=0):
    """flat shape in x/z, thickness d, front at -y"""
    if rnd:poly=poly.buffer(-rnd).buffer(rnd*2).buffer(-rnd)
    poly=poly.buffer(-r);cu=bpy.data.curves.new('s','CURVE');cu.dimensions='2D';cu.fill_mode='BOTH';cu.extrude=max(d/2-r,.001);cu.bevel_depth=r;cu.bevel_resolution=6
    for g in (poly.geoms if hasattr(poly,'geoms') else [poly]):
        for ring in [g.exterior]+list(g.interiors):
            c=list(ring.coords)[:-1];s=cu.splines.new('POLY');s.points.add(len(c)-1);s.use_cyclic_u=True
            for p,q in zip(s.points,c):p.co=(q[0],q[1],0,1)
    o=bpy.data.objects.new('s',cu);bpy.context.collection.objects.link(o);o.location=loc
    from mathutils import Euler
    o.rotation_mode='QUATERNION';o.rotation_quaternion=Euler(rot).to_quaternion()@Euler((math.pi/2,0,0)).to_quaternion();cu.materials.append(m);return o
def star(R,k=.5,n=5):return Polygon([((R if i%2==0 else R*k)*math.sin(i*math.pi/n),(R if i%2==0 else R*k)*math.cos(i*math.pi/n)) for i in range(2*n)])
def rect(w,h,r=0):
    p=Polygon([(-w/2,-h/2),(w/2,-h/2),(w/2,h/2),(-w/2,h/2)]);return p.buffer(-r).buffer(r,quad_segs=16) if r else p
def disc(r):
    from shapely.geometry import Point
    return Point(0,0).buffer(r,quad_segs=48)
def rod(a,b,r,m):
    a,b=V(a),V(b);d=b-a;bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=d.length,vertices=48,location=(a+b)/2);o=bpy.context.object;o.rotation_euler=d.to_track_quat('Z','Y').to_euler();fin(o,m);ball(r,a,m);ball(r,b,m);return o
def group(before,loc=(0,0,0),rot=(0,0,0)):
    e=bpy.data.objects.new('g',None);bpy.context.collection.objects.link(e)
    for o in list(bpy.data.objects):
        if o not in before and o is not e and o.parent is None:o.parent=e
    e.location=loc;e.rotation_euler=rot;return e
snap=lambda:set(bpy.data.objects)
