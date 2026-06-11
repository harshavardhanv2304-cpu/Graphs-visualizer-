# ─── Graph Visualizer — Makefile ─────────────────────────────────────────────
# Requires: g++ (C++17), curl (to fetch header-only deps)
#
# make deps    — download httplib.h and json.hpp into api/
# make build   — compile the C++ server
# make run     — build + start server on :8080
# make clean   — remove build artifacts

CXX      = g++
CXXFLAGS = -std=c++17 -O2 -Wall -Iinclude -Iapi
TARGET   = server
SRC      = api/server.cpp src/graph_engine.cpp

.PHONY: all deps build run clean

all: deps build

deps:
	@echo "Fetching header-only dependencies..."
	curl -sL https://raw.githubusercontent.com/yhirose/cpp-httplib/master/httplib.h \
	     -o api/httplib.h
	curl -sL https://raw.githubusercontent.com/nlohmann/json/develop/single_include/nlohmann/json.hpp \
	     -o api/json.hpp
	@echo "Done."

build:
	$(CXX) $(CXXFLAGS) $(SRC) -o $(TARGET) -lpthread
	@echo "Built: ./$(TARGET)"

run: build
	./$(TARGET)

clean:
	rm -f $(TARGET)
