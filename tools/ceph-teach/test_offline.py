"""Synthetic fixtures only. No model files or archive needed."""
import unittest
from unittest.mock import patch
import hashlib
import numpy as np
from PIL import Image
import torch
from inference import apply, Fine, Local, infer, native, record, pack_training

class TestOffline(unittest.TestCase):
    def test_grid(self):
        for w,h in ((800,400),(400,800),(821,777)):
            corners=np.array([[0.,0.],[w-1.,h-1.]])
            scale=128/max(w,h)
            grid=(corners+.5)*scale+(128-np.array([w,h])*scale)/2-.5
            np.testing.assert_allclose(native(grid,w,h),corners,atol=1e-7)

    def test_invalid(self):
        xy=np.zeros((29,2))
        for x in (float("nan"),-1,320):
            xy[0,0]=x
            with self.assertRaises(ValueError):
                record(bytes(32),(320,240),xy)
        with self.assertRaises(ValueError):
            infer(None,Image.new("L",(400,800)))

    def test_residual(self):
        a=np.zeros((1,29,2),dtype=np.float32)
        b=apply(a,np.array([[[9,2],[4,2]]]),[20,22],[1,.5])
        self.assertEqual(b.sum(),3)
        self.assertEqual(a.sum(),0)
        np.testing.assert_array_equal(b[0,22],[2,1])

    def test_binding(self):
        approved={bytes([i])*32:(8,8,hashlib.sha256(bytes([i])*64).digest()) for i in range(48)}
        items=[(s,Image.new("L",(8,8),s[0])) for s in approved]
        with patch("inference.infer",return_value=np.zeros((29,2))):
            self.assertEqual(len(pack_training(None,approved,items)),48*272)
            for bad in (items[:-1],items+[items[0]],[(items[2][0],items[3][1])]):
                with self.assertRaises(ValueError):
                    pack_training(None,approved,bad)

    def test_shapes(self):
        torch.set_num_threads(2)
        torch.manual_seed(12)
        nets=[m.eval() for m in (Fine(),Local(6),Local(2))]
        xy=infer(nets,Image.fromarray(np.arange(384*240,dtype=np.uint8).reshape(384,240)))
        self.assertEqual(xy.shape,(29,2))
        self.assertTrue(np.isfinite(xy).all())

if __name__=="__main__":
    unittest.main()
