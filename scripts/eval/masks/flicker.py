"""Trembling of a white ring that follows each player, from the real code: colour rule and player shapes, with and
without `playermask.steadied`. Lower is steadier. Run: engine/.venv/bin/python scripts/eval/masks/flicker.py"""
from common import ANALYSIS as A, HOME as H, VIDEO as V
import numpy as np
import cv2
from trama_match.vision.frames import read_frames
from trama_match.vision import frontmask,ground,playermask as pm,playershape,pointtrack
s=pointtrack.load_samples(A);ti=[x["t"] for x in s];W,Hh=1280,720;fit=(0,0,W,Hh);model=playershape.load(H)
tot={}
for start in (4308.0,712.0,300.0,2000.0):
    cam=ground.stretch(V,A,start,start+2.2,W,Hh);F=[(np.ascontiguousarray(f),pm.tracks_at(s,ti,t),ground.matrix_at(cam,t)) for t,f in read_frames(V,25,W,Hh,start=start,duration=2)]
    common=set(F[0][1]);[common.intersection_update(x[1]) for x in F];tr=sorted(common,key=lambda k:-(F[0][1][k][3]-F[0][1][k][1]))[:10]
    for rule in ("colore","sagome"):
      for st in (False,True):
        ms=[];prev=None;before={}
        for f,b,p in F:
            m=pm.player_mask(f,list(b.values()),fit,None,p,prev) if rule=="colore" else frontmask.front_mask(f,list(b.values()),fit,None,p,model,prev)
            if st and prev is not None: m=pm.steadied(m,prev,b,before,fit)
            prev,before=m,b;ms.append(m)
        for k in tr:
            pa=np.array([[(x[1][k][0]+x[1][k][2])/2*W,x[1][k][3]*Hh] for x in F]);q=np.array([pa[max(0,i-7):i+8].mean(axis=0) for i in range(len(pa))])
            hh=int((F[0][1][k][3]-F[0][1][k][1])*Hh);rx,ry=int(hh*.75),int(hh*.28);R=np.zeros((2*ry+13,2*rx+13),np.float32);cv2.ellipse(R,(rx+6,ry+6),(rx,ry),0,0,360,1,max(2,hh//12));vis=[]
            for i,m in enumerate(ms):
                x0,y0=int(q[i][0])-rx-6,int(q[i][1])-ry-6
                if x0<0 or y0<0 or x0+R.shape[1]>W or y0+R.shape[0]>Hh: vis=None;break
                vis.append(R*(1-m[y0:y0+R.shape[0],x0:x0+R.shape[1]]))
            if vis:
                e=tot.setdefault((rule,st),[0,0]);e[0]+=np.mean([np.abs(vis[i]-(vis[i-1]+vis[i+1])/2).sum() for i in range(1,len(vis)-1)]);e[1]+=1
    print(start,flush=True)
for k,(a,n) in sorted(tot.items()): print(k,round(a/n,1),n)
