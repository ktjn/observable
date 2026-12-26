#!/bin/sh
# Reference agent for harness tests: applies the task's solution overlay ($BENCH_SOLUTION).
set -eu
cp -R "$BENCH_SOLUTION/." .
