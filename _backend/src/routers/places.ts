import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { geocodePlace, autocompletePlace } from '../repo/places-repo.js';
import { validateRequiredString } from '../utils/validation.js';

const router = Router();

router.get('/api/places/geocode', requireAuth, async (req: Request, res: Response) => {
  try {
    const placeResult = validateRequiredString(req.query.place as string, 'place');
    if (!placeResult.valid) {
      return res.status(400).json({ error: placeResult.error });
    }

    const result = await geocodePlace(placeResult.value);

    // Return success response
    res.json(result);

  } catch (e: any) {
    console.error('Geocoding endpoint error:', e);
    
    // Specific error handling for common cases
    if (e.message?.includes('not found')) {
      return res.status(404).json({ 
        error: 'Place not found',
        message: 'Could not find coordinates for the given place name'
      });
    }
    
    if (e.message?.includes('quota')) {
      return res.status(503).json({ 
        error: 'Geocoding service temporarily unavailable',
        message: 'API quota exceeded'
      });
    }
    
    if (e.message?.includes('authentication')) {
      return res.status(500).json({ 
        error: 'Service configuration error' 
      });
    }
    
    res.status(500).json({ 
      error: 'Internal server error',
      message: e.message 
    });
  }
});

router.get('/api/places/autocomplete', requireAuth, async (req: Request, res: Response) => {
  try {
    const qResult = validateRequiredString(req.query.q as string, 'q');
    if (!qResult.valid) {
      return res.status(400).json({ error: qResult.error });
    }

    const result = await autocompletePlace(qResult.value);
    res.json(result);

  } catch (e: any) {
    console.error('Autocomplete endpoint error:', e);
    res.status(500).json({ 
      error: 'Internal server error',
      message: e.message 
    });
  }
});

export default router;
