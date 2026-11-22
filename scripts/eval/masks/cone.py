"""Trembling due to the mask with a light cone cut around the player against pool under and shaft in front (simulated beam,
fixed in place). Argument: a PNG, old look above and new below."""
import sys
from common import ANALYSIS as A, HOME as H, VIDEO as V
import numpy as np,cv2
from trama_match.vision.frames import read_frames
from trama_match.vision import ground,playermask as pm,pointtrack
s=pointtrack.load_samples(A);ti=[x["t"] for x in s];W,Hh=1280,720;fit=(0,0,W,Hh)
def beam(cx,cy,rx,ry,peak,shaft,base):
    a=np.zeros((Hh,W),np.float32);top=max(0,cy-.6*Hh)
    Y,X=np.mgrid[0:Hh,0:W].astype(np.float32)
    if shaft:
        for i in range(1,19):
            w=i/18;v=np.clip((Y-top)/max(1,cy-top),0,1);hw=rx*(.14*w+(w-.14*w)*v);lay=(np.abs(X-cx)<=hw)&(Y<=cy)&(Y>=top)
            g=(peak*.85/18)*v*lay;a=a+g*(1-a)
    if base:
        for k,val in ((1.15,peak),(.6,min(1,peak*1.6))):
            d=np.sqrt(((X-cx)/(rx*k))**2+((Y-cy)/(ry*k))**2);g=np.clip(1-d,0,1)*val;a=a+g*(1-a)
    return a
for start in (4308.0,712.0,300.0):
    near=[x for x in s if start<=x["t"]<=start+2];f0=pm.sample_boxes(near[0]);l=pm.sample_boxes(near[-1]);ks=[k for k in f0 if k in l]
    tr=max(ks,key=lambda k:abs(f0[k][0]-l[k][0])+abs(f0[k][1]-l[k][1]))
    cam=ground.stretch(V,A,start,start+2.2,W,Hh);prev=None;OLD=[];NEW=[];shots=[]
    for t,f in read_frames(V,25,W,Hh,start=start,duration=2):
        f=np.ascontiguousarray(f);m=pm.player_mask(f,pm.boxes_at(s,ti,t),fit,None,ground.matrix_at(cam,t),prev);prev=m
        if not OLD:
            b=f0[tr];cx,cy=(b[0]+b[2])/2*W,b[3]*Hh;bh=(b[3]-b[1])*Hh;rx,ry=bh*.9,bh*.3
            full=beam(cx,cy,rx,ry,.6,True,True);base=beam(cx,cy,rx,ry,.6,False,True);sh=beam(cx,cy,rx,ry,.36,True,False)
        old=full*(1-m);new=1-(1-base*(1-m))*(1-sh)
        OLD.append(old);NEW.append(new)
        if len(shots)<5: shots.append((f,old,new,int(cx),int(cy)))
    # flicker: a pixel's departure from the mean of its neighbours in time, compared after following the player is not needed: both move alike
    fl=lambda L:np.mean([np.abs(L[i]-(L[i-1]+L[i+1])/2).sum() for i in range(1,len(L)-1)])
    print(start,tr,"tremolio (somma alpha) vecchio %.0f nuovo %.0f rapporto %.2f"%(fl(OLD),fl(NEW),fl(NEW)/fl(OLD)))
    if start==4308.0:
        rows=[]
        for j in (1,2):
            cells=[]
            for sh_ in shots[:4]:
                f,x,y=sh_[0],sh_[j],None;cx,cy=sh_[3],sh_[4];c=(f*(1-x[...,None])+255*x[...,None])
                cells.append(cv2.resize(c[max(0,cy-110):cy+25,max(0,cx-60):cx+60].astype(np.uint8),None,fx=3,fy=3,interpolation=cv2.INTER_LINEAR))
            rows.append(np.hstack(cells))
        cv2.imwrite(sys.argv[1],np.vstack(rows))
