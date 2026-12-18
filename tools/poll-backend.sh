#!/usr/bin/env bash
# Polls localhost:9001 until it responds, triggering the Play app to compile.
# Stops on an HTTP error (e.g. a compile error), because each further request would make Play compile again.
url=http://localhost:9001/api/buildinfo

while true; do
  curl -sf -o /dev/null "$url"
  case $? in
    0) exit 0 ;;
    22) # curl -f exits with 22 if the server responded with an HTTP error
      echo "The backend responded with an error (see the sbt output). Fix it, then click \"Retry\" in the browser."
      exit 0
      ;;
  esac
  sleep 0.5
done
