from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import numpy as np
from PIL import Image
from backend import crop_learning as c


class CropLearningTests(unittest.TestCase):
    def setUp(self):
        self.d=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.models=self.d/'models'
        self.rgb=np.full((96,96,3),[26,105,169],np.uint8)
        self.rgb[18:75,45:55]=[193,201,172]
        self.mask=np.zeros((96,96),bool)
        self.mask[20:75,45:55]=True
        self.labels=np.zeros(self.mask.shape,np.uint8)
        self.labels[18:20,45:55]=1
        self.labels[55:62,51:55]=2

    def test_sparse_update_and_merge(self):
        out=c.save_feedback(self.rgb,self.mask,self.labels,'blue',self.d)
        with Image.open(out) as im:
            a=np.asarray(im.getchannel('A'))
            self.assertEqual(a[18,45],255)
            self.assertEqual(a[59,51],0)
        self.labels[:]=0
        self.labels[18,45]=2
        c.save_feedback(self.rgb,self.mask,self.labels,'blue',self.d)
        with np.load(next((self.d/'labels/blue').glob('*.npz'))) as f:
            self.assertEqual(len(f['y']),48)
            self.assertEqual(f['y'].sum(),19)

    def test_empty(self):
        with self.assertRaises(ValueError):
            c.save_feedback(self.rgb,self.mask,self.labels*0,'blue',self.d)

    def test_tiles(self):
        shape=(790,1100)
        a=np.zeros(shape,int)
        for halo,inner,local in c.tiles(shape):
            self.assertEqual(a[halo][local].shape,a[inner].shape)
            a[inner]+=1
        self.assertTrue((a==1).all())

    def test_gate(self):
        zero=np.zeros((14,64),np.float32)
        c.atomic_npz(self.models/'blue.npz',scores=zero)
        c.atomic_npz(self.d/'blue_replay.npz',initial=zero,x=np.zeros((1,14),np.uint8),
                     y=np.zeros(1),w=np.ones(1))
        c.save_feedback(self.rgb,self.mask,self.labels,'blue',self.d)
        with patch.object(c,'evaluate',side_effect=[(.8,.85),(.6,.9)]):
            self.assertFalse(c.retrain('blue',self.d,self.models)['accepted'])
        np.testing.assert_array_equal(zero,c.load('blue',self.models))
        with patch.object(c,'evaluate',side_effect=[(.8,.85),(.81,.86)]):
            self.assertTrue(c.retrain('blue',self.d,self.models)['accepted'])
        self.assertTrue(c.load('blue',self.models).any())
        self.assertTrue((self.models/'blue_previous.npz').exists())

    def test_routing(self):
        for color,k in [([26,105,169],'blue'),([167,73,88],'pink'),([198,197,197],'gray')]:
            self.assertEqual(c.background(np.full((80,80,3),color,np.uint8)),k)

