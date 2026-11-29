#!/bin/bash
# Reproduce: a scope like a run's, a detached dummy job started inside it, then the scope is ended like the engine does.
U=botyard-run-repro-$$.scope; D=$(mktemp -d); CMD="$1"
systemd-run --user --scope --quiet --collect --unit=$U -- bash -c "setsid nohup $CMD bash -c 'sleep 4; echo ran > $D/block; touch $D/job.done' > $D/log 2>&1 &
sleep 2" 
systemctl --user stop $U 2>/dev/null   # run ends: whatever is left in the scope is stopped
sleep 7
echo "[$CMD] block: $(cat $D/block 2>/dev/null || echo MISSING)  done: $(ls $D/job.done 2>/dev/null || echo MISSING)"
