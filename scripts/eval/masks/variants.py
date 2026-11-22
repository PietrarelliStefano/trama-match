"""Prototype behind `steadied`: other ways of steadying the mask, on the same measure as flicker.py. It has its own copy
of the colour rule, which may drift from the engine's; edit V_ for the variants. Argument: a PNG for the look.
Results are in docs/STATO.md."""
import sys,pickle
from common import ANALYSIS as A, HOME as H, VIDEO as V
from bisect import bisect_left
import numpy as np,cv2
from trama_match.vision.frames import read_frames
from trama_match.vision import ground,playermask as pm,pointtrack
s=pointtrack.load_samples(A);ti=[x["t"] for x in s];W,Hh=1280,720
def boxes(t):
    i=bisect_left(ti,t);a,b=s[max(0,i-1)],s[min(i,len(s)-1)];A_,B_=pm.sample_boxes(a),pm.sample_boxes(b)
    f=(t-a["t"])/max(1e-6,b["t"]-a["t"]);out={}
    for k,x in A_.items():
        o=B_.get(k);out[k]=[u+(v-u)*f for u,v in zip(x,o)] if o else list(x)
    for k,x in B_.items(): out.setdefault(k,list(x))
    return out
def smooth(u,lo,hi): 
    v=np.clip((u-lo)/(hi-lo),0,1);return v*v*(3-2*v)
def mask(frame,bx,pitch,st,o):
    m=np.zeros((Hh,W),np.float32);lines=None
    v=(pitch@np.c_[pm.PITCH_LINES,np.ones(len(pm.PITCH_LINES))].T).T if pitch is not None else None
    if v is not None: lines=v[:,:2]/v[:,2:]*[W,Hh]
    scale=W/1920;margin=pm.LINE_REACH*scale;new={}
    src=cv2.GaussianBlur(frame,(0,0),o["blur"]) if o.get("blur") else frame
    prev=st.get("m")
    for k,(x1,y1,x2,y2) in bx.items():
        bw,bh=(x2-x1)*W,(y2-y1)*Hh;X0=max(0,int(x1*W-pm.PAD_X*bw));X1=min(W,int(x2*W+pm.PAD_X*bw)+1);Y0=max(0,int(y1*Hh-pm.PAD_TOP*bh));Y1=min(Hh,int(y2*Hh+pm.PAD_BOTTOM*bh)+1)
        if X1-X0<3 or Y1-Y0<3: continue
        part=src[Y0:Y1,X0:X1].astype(np.int16)
        c=np.median(np.concatenate([part[0],part[-1],part[:,0],part[:,-1]]),axis=0)
        if o.get("col"):
            old=st.get("c",{}).get(k);c=c if old is None else old+(c-old)*o["col"]
        new[k]=c
        d=np.abs(part-c).sum(axis=2);pl=d>pm.COLOR_DISTANCE
        if o.get("shadow"):
            sc=max(1,c.sum());sp=np.maximum(1,part.sum(axis=2));chroma=np.abs(part/sp[...,None]-c/sc).sum(axis=2)
            yy=(np.arange(Y0,Y1)>=y1*Hh+o["shadow"]*bh)[:,None]
            shade=(chroma<o.get("chroma",.08))&(sp<sc)&(sp>.3*sc)&yy
            pl=pl&~shade
        if prev is not None and o.get("hyst",True): pl|=(prev[Y0:Y1,X0:X1]>.5)&(d>pm.KEEP_DISTANCE)
        if lines is not None:
            n=(lines[:,0]>X0-margin)&(lines[:,0]<X1+margin)&(lines[:,1]>Y0-margin)&(lines[:,1]<Y1+margin)
            if n.any(): pl=pm._without_lines(frame[Y0:Y1,X0:X1].astype(np.int16),pl,lines[n]-[X0,Y0],scale)
        pl=pm._without_specks(pl)
        if o.get("soft"):
            lo,hi=o["soft"];grown=cv2.dilate(pl.astype(np.uint8),np.ones((3,3),np.uint8))
            a=np.where(pl,np.maximum(smooth(d,lo,hi),.0),0)*1.0
            a=np.maximum(a,smooth(d,lo,hi)*grown)
            a=a.astype(np.float32)
        else: a=pl.astype(np.float32)
        m[Y0:Y1,X0:X1]=np.maximum(m[Y0:Y1,X0:X1],a)
    m=cv2.GaussianBlur(m,(0,0),o.get("final",.8))
    if o.get("ema") and prev is not None:
        out=m.copy();pb=st["b"]
        for k,b in bx.items():
            if k not in pb: continue
            q=pb[k];dx,dy=int(round(((b[0]+b[2])-(q[0]+q[2]))/2*W)),int(round(((b[1]+b[3])-(q[1]+q[3]))/2*Hh))
            x0,y0,x1,y1=int(b[0]*W-.3*(b[2]-b[0])*W),int(b[1]*Hh-.15*(b[3]-b[1])*Hh),int(b[2]*W+.3*(b[2]-b[0])*W),int(b[3]*Hh+.1*(b[3]-b[1])*Hh)
            x0,y0=max(x0,max(0,dx)),max(y0,max(0,dy));x1,y1=min(x1,min(W,W+dx)),min(y1,min(Hh,Hh+dy))
            if x1<=x0 or y1<=y0: continue
            cur=m[y0:y1,x0:x1];pv=prev[y0-dy:y1-dy,x0-dx:x1-dx];wt=np.where(cur>pv,o.get("rise",o["ema"]),o["ema"]);out[y0:y1,x0:x1]=cur*wt+pv*(1-wt)
        st["leak"]=st.get("leak",0)+float(((m>.5)&(out<.5)).sum());st["n"]=st.get("n",0)+1
        m=out
    st.update(m=m,c=new,b=bx);return m
V_={"attuale":{},"ema.35":{"ema":.35},"sal.6 sc.35":{"ema":.35,"rise":.6},"sal.8 sc.35":{"ema":.35,"rise":.8},"sal.8 sc.25":{"ema":.25,"rise":.8},"sal1 sc.35":{"ema":.35,"rise":1.0},"sal1 sc.25":{"ema":.25,"rise":1.0}}
tot={k:[0,0,0] for k in V_}
sheet={}
for start in (4308.0,712.0,300.0,2000.0):
    cam=ground.stretch(V,A,start,start+2.2,W,Hh);frames=[(t,np.ascontiguousarray(f),boxes(t),ground.matrix_at(cam,t)) for t,f in read_frames(V,25,W,Hh,start=start,duration=2)]
    common=set(frames[0][2]);[common.intersection_update(x[2]) for x in frames]
    # players by size on screen, away from the frame edge
    tr=sorted(common,key=lambda k:-(frames[0][2][k][3]-frames[0][2][k][1]))[:10]
    path={k:np.array([[(x[2][k][0]+x[2][k][2])/2*W,x[2][k][3]*Hh] for x in frames]) for k in tr}
    for k in tr:
        p=path[k];q=p.copy()
        for i in range(len(p)): q[i]=p[max(0,i-7):i+8].mean(axis=0)
        path[k]=q
    for name,o in V_.items():
        st={};ms=[]
        for t,f,b,pit in frames: ms.append(mask(f,b,pit,st,o))
        if st.get("n"): print(name,"px di giocatore scoperti a fotogramma",int(st["leak"]/st["n"]),flush=True)
        for k in tr:
            hh=int((frames[0][2][k][3]-frames[0][2][k][1])*Hh);rx,ry=int(hh*.75),int(hh*.28);R=np.zeros((2*ry+13,2*rx+13),np.float32);cv2.ellipse(R,(rx+6,ry+6),(rx,ry),0,0,360,1,max(2,hh//12))
            crops=[]
            for i,m in enumerate(ms):
                cx,cy=int(path[k][i][0]),int(path[k][i][1]);x0,y0=cx-rx-6,cy-ry-6
                if x0<0 or y0<0 or x0+R.shape[1]>W or y0+R.shape[0]>Hh: crops=None;break
                crops.append(m[y0:y0+R.shape[0],x0:x0+R.shape[1]])
            if crops is None: continue
            vis=[R*(1-c) for c in crops]
            fl=np.mean([np.abs(vis[i]-(vis[i-1]+vis[i+1])/2).sum() for i in range(1,len(vis)-1)])
            tot[name][0]+=fl;tot[name][1]+=np.mean([(R*c).sum() for c in crops])/R.sum();tot[name][2]+=1
        if start==712.0 and name in ("attuale","sal.8 sc.35","sal1 sc.25"):
            k=tr[3];hh=int((frames[0][2][k][3]-frames[0][2][k][1])*Hh);rows=[]
            for i in range(10,16):
                cx,cy=int(path[k][i][0]),int(path[k][i][1]);lay=np.zeros((Hh,W),np.float32);cv2.ellipse(lay,(cx,cy),(int(hh*.7),int(hh*.26)),0,0,360,.35,-1);cv2.ellipse(lay,(cx,cy),(int(hh*.7),int(hh*.26)),0,0,360,1,max(2,hh//12))
                al=(lay*(1-ms[i]))[...,None];c=frames[i][1]*(1-al)+255*al;rows.append(cv2.resize(c[max(0,cy-hh-14):cy+hh//2,max(0,cx-hh):cx+hh].astype(np.uint8),(240,int(240*(hh*1.5+14)/(2*hh))),interpolation=cv2.INTER_LINEAR))
            sheet[name]=np.hstack(rows)
    print("clip",start,"ok",flush=True)
b=tot["attuale"][0]
for n,(f,c,k) in tot.items(): print(f"{n:16s} tremolio {f/k:7.1f}  ({f/b:.2f} del attuale)  anello coperto {100*c/k:.1f}%  [{k}]")

cv2.imwrite(sys.argv[1],np.vstack(list(sheet.values())))
