import base64
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

from backend import cutout
from backend.desktop import Desktop
from backend.queue import Worker, database, digest, snapshot, resolve
from test_backend import cycle


def seedling(path, mixed=False):
    # Procedural test card, unrelated to any real research photo.
    W,H=640,800
    if mixed:
        arr = np.random.default_rng(10).integers(-38,39,(H,W,1))
        image = Image.fromarray(np.clip(arr + [98,73,49],0,255).astype('uint8'))
        ImageDraw.Draw(image).rectangle((10,260,630,285),fill=(55,52,50))
    else:
        image = Image.new("RGB",(W,H),(244,244,241))
    draw=ImageDraw.Draw(image)
    draw.polygon([(317,510),(308,238),(260,36),(324,209),(331,510)],fill=(72,139,38))
    draw.polygon([(319,421),(391,197),(514,95),(414,208),(322,455)],fill=(50,111,37))
    draw.polygon([(318,380),(202,222),(79,194),(199,240),(319,408)],fill=(96,148,28))
    draw.line([(322,450),(322,539)],fill=(175,196,88),width=11)
    draw.ellipse((295,510,327,552),fill=(192,134,45))
    for i in range(-4,5):
        draw.line([(320,539),(320+i*18,605),(320+i*29,750-abs(i)*14)],
                  fill=(222,208,170),width=3 if i else 1)
    image.save(path)


class CutoutTests(unittest.TestCase):
    def setUp(self):
        root=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.src,self.out=root/"in",root/"out"
        self.src.mkdir()

    def test_batch(self):
        seedling(self.src/"a.png")
        seedling(self.src/"b.png",True)
        (self.src/"copy.png").write_bytes((self.src/"a.png").read_bytes())
        (self.src/"ignore.mp4").write_bytes(b"skip")
        Image.new("RGB",(40,40),"white").save(self.src/"blank.png")
        before={p:digest(p) for p in self.src.iterdir()}
        with database(self.out,self.src) as db, patch("socket.socket.connect",side_effect=AssertionError) as connect:
            w=Worker(db,self.out,"cutout",delay=0)
            cycle(w)
            jobs={j["input_ref"]:j for j in snapshot(db)["jobs"]}
            self.assertEqual(len(jobs),4)
            self.assertEqual(jobs["blank.png"]["error"]["error_code"],"no_foreground")
            self.assertEqual(jobs["copy.png"]["duplicate_of"],jobs["a.png"]["job_id"])
            for name in ("a.png","b.png"):
                j=jobs[name]
                if name == "b.png" and not cutout.WEIGHTS.exists():
                    self.assertEqual(j["status"],"failed")
                    self.assertEqual(j["error"]["error_code"],"model_unavailable")
                    continue
                self.assertEqual(j["status"],"needs_review",j)
                self.assertEqual("complex_background" in j["review_reasons"],name=="b.png")
                def read(kind):
                    with Image.open(resolve(db,self.out,j["job_id"],kind)["path"]) as im:
                        return np.array(im)
                rgba=read("cutout")
                mask=read("mask")
                self.assertEqual(rgba.shape,(800,640,4))
                np.testing.assert_array_equal(rgba[:,:,3],mask)
                with Image.open(self.src/name) as im:
                    np.testing.assert_array_equal(rgba[:,:,:3],np.array(im))
                for x,y in [(260,36),(318,320),(323,485),(309,531),(320,715)]:
                    self.assertEqual(mask[y,x],255,(name,x,y))
                self.assertEqual(mask[10,15],0)
                self.assertEqual(mask[675,331],0, "background between roots")
            previous=snapshot(db)
            cycle(Worker(db,self.out,"cutout",delay=0))
            self.assertEqual(previous,snapshot(db))
            connect.assert_not_called()
        self.assertEqual(before,{p:digest(p) for p in self.src.iterdir()})
        app=Desktop(None,None)
        app.updateConfig(dict(input_root=str(self.src),output_root=str(self.out),
                              profile_id="cutout",profile_version="1"))
        for kind in ("cutout","mask"):
            data=app.getPreview(dict(job_id=jobs["a.png"]["job_id"],kind=kind))
            self.assertEqual(data["mime"],"image/png")
            with Image.open(BytesIO(base64.b64decode(data["base64"]))) as im:
                im.verify()

    def test_invalid_model(self):
        with patch.object(cutout,"_net",None),patch.object(cutout,"WEIGHTS",self.src/"missing"):
            with self.assertRaises(cutout.MissingWeights):
                cutout.saliency(np.zeros((32,32,3),dtype=np.uint8))

    def test_blue_fabric_and_multiple_plants(self):
        from backend.rice_matte import blue
        img = Image.new("RGB",(640,420),(33,117,173))
        draw = ImageDraw.Draw(img)
        for x in range(0,640,34):
            draw.line((x,0,x,419),fill=(13,53,93),width=12)
        draw.rectangle((0,120,125,270),fill="white")
        for x in (270,420):
            draw.line((x,34,x,188),fill=(56,129,45),width=2)
            draw.ellipse((x-8,180,x+8,199),fill=(128,93,48))
            draw.line((x,195,x,360),fill=(220,222,230),width=1)
        m=blue(np.asarray(img))
        self.assertFalse(m[:, :200].any())
        for x in (270,420):
            self.assertTrue(m[34:361,x].all())
        self.assertLess(m.mean(),.01)

    def test_pink_seed(self):
        from backend.rice_matte import specimen
        img=np.full((320,320,3),[164,73,87],dtype=np.uint8)
        img[120:145,80:111]=[60,39,21]
        img[145:300,100]=[210,202,218]
        m,_=specimen(img)
        self.assertTrue(m[120:300,100].all())
        self.assertFalse(m[:,15].any())

    def test_grid_preserves_original_positions(self):
        from backend.rice_matte import contact_sheet
        im=np.full((451,1040,3),255,dtype=np.uint8)
        im[10:40,:]=0
        for y in (54,252):
            for center,bg in zip([130,390,650,910],[(34,110,174),(163,67,73)]*2):
                im[y:y+160,center-80:center+80]=bg
                im[y+15:y+145,center]=[222,216,177]
        m,n=contact_sheet(im,False)
        self.assertEqual(n,8)
        self.assertEqual(int(m.sum()),8*130)
        self.assertTrue(m[300,910])
        self.assertFalse(m[:54].any())

    def test_filament_model_connectivity_and_growth(self):
        from backend.rice_matte import extend_filaments
        rgb=np.zeros((180,180,3),np.uint8)
        base=np.zeros((180,180),bool)
        base[80:100,80:100]=True
        rgb[75:80,84,0]=200
        rgb[69:71,84,0]=200
        scores=np.zeros((11,64))
        scores[0,50]=2
        out=extend_filaments(rgb,base,scores)
        self.assertTrue(out[75:80,84].all())
        self.assertFalse(out[69:71,84].any())
        self.assertTrue(out[base].all())
        np.testing.assert_array_equal(extend_filaments(rgb,base,np.ones_like(scores)),base)

    def test_local_weights_reload(self):
        from backend import rice_matte
        weights=self.src/'edge.npz'
        with patch.object(rice_matte,'EDGE_MODEL',weights):
            self.assertIsNone(rice_matte.edge_model())
            np.savez(weights,scores=np.ones((11,64)))
            self.assertEqual(rice_matte.edge_model().shape,(11,64))
