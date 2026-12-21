package com.cryptofuturessim.engine;

import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.springframework.stereotype.Component;

@Component
public class UserLock {

    private static final class LockEntry {
        final ReentrantLock lock = new ReentrantLock(true);
        final AtomicInteger refCount = new AtomicInteger(0);
    }

    private final ConcurrentHashMap<String, LockEntry> locks = new ConcurrentHashMap<>();

    public <T> T withLock(String userId, Supplier<T> action) {
        Objects.requireNonNull(userId, "userId must not be null");
        Objects.requireNonNull(action, "action must not be null");

        LockEntry entry = locks.compute(userId, (key, existing) -> {
            LockEntry target = existing != null ? existing : new LockEntry();
            target.refCount.incrementAndGet();
            return target;
        });

        entry.lock.lock();
        try {
            return action.get();
        } finally {
            entry.lock.unlock();
            locks.compute(userId, (key, existing) -> {
                if (existing == entry && existing.refCount.decrementAndGet() == 0) {
                    return null;
                }
                return existing;
            });
        }
    }

    public void withLockVoid(String userId, Runnable action) {
        Objects.requireNonNull(action, "action must not be null");
        withLock(userId, () -> {
            action.run();
            return null;
        });
    }

    public int getActiveLockCount() {
        return locks.size();
    }
}
