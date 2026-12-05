package main

import (
	"bytes"
	"encoding/json"
	"maps"
	"testing"
)

func TestWriteVersionJSON(t *testing.T) {
	var out bytes.Buffer
	if err := writeVersionJSON(&out); err != nil {
		t.Fatal(err)
	}
	var got map[string]string
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !maps.Equal(got, map[string]string{"version": Version, "commit": Commit}) {
		t.Fatalf("unexpected build metadata: %s", out.Bytes())
	}
}
