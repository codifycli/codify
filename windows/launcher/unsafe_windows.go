//go:build windows

package main

import "unsafe"

func unsafeAdd(pointer *uint16, index int) unsafe.Pointer {
	return unsafe.Add(unsafe.Pointer(pointer), index*2)
}
