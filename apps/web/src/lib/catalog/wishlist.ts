'use client';
import type { CatalogTrack } from '@swarmplay/core';
import { idbAll, idbDelete, idbPut } from '../p2p/idb';

/** "Request": a song nobody is currently sharing. Kept on this device; fetched automatically once peers appear. */
export const addToWishlist = (t: CatalogTrack) => idbPut('wishlist', t.infohash, t);
export const removeFromWishlist = (infohash: string) => idbDelete('wishlist', infohash);
export const readWishlist = () => idbAll<CatalogTrack>('wishlist');
