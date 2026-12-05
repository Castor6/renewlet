package main

import (
	"encoding/json"
	"io"
)

// Release builds set these values with linker flags.
var (
	Version   = "0.0.0-dev"
	Commit    = "dev"
	BuildTime = ""
	BuildType = "source"
)

func writeVersionJSON(w io.Writer) error {
	return json.NewEncoder(w).Encode(struct {
		Version string `json:"version"`
		Commit  string `json:"commit"`
	}{Version: Version, Commit: Commit})
}
