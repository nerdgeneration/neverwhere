package main

import (
	_ "embed"
	"encoding/binary"
	"errors"
)

// iconICO is the tray icon, produced by tools/gen_icon.py.
//
//go:embed icon.ico
var iconICO []byte

// pickIconImage returns the raw image data (the part CreateIconFromResourceEx
// wants) of the entry in an .ico file that best fits a size x size icon: the
// smallest one that is at least that big, else the biggest available.
func pickIconImage(ico []byte, size int) ([]byte, error) {
	if len(ico) < 6 || binary.LittleEndian.Uint16(ico[0:]) != 0 || binary.LittleEndian.Uint16(ico[2:]) != 1 {
		return nil, errors.New("not an .ico file")
	}
	count := int(binary.LittleEndian.Uint16(ico[4:]))
	if count == 0 || len(ico) < 6+16*count {
		return nil, errors.New("truncated .ico directory")
	}
	var best []byte
	bestW := 0
	for i := 0; i < count; i++ {
		entry := ico[6+16*i:]
		w := int(entry[0])
		if w == 0 {
			w = 256
		}
		n := int(binary.LittleEndian.Uint32(entry[8:]))
		off := int(binary.LittleEndian.Uint32(entry[12:]))
		if n <= 0 || off < 0 || off+n > len(ico) {
			return nil, errors.New("corrupt .ico entry")
		}
		better := best == nil ||
			(bestW < size && w > bestW) || // still too small: bigger is better
			(w >= size && w < bestW) // big enough: smaller is better
		if better {
			best, bestW = ico[off:off+n], w
		}
	}
	return best, nil
}
