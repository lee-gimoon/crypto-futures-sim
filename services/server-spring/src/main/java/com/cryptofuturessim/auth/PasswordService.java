package com.cryptofuturessim.auth;

import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;

@Service
public class PasswordService {

    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder();

    public String hash(String raw) {
        return encoder.encode(raw);
    }

    public boolean matches(String raw, String encoded) {
        if (raw == null || encoded == null || encoded.isBlank()) {
            return false;
        }
        return encoder.matches(raw, encoded);
    }

    private volatile String dummyHash;

    /**
     * Runs the same bcrypt work as a real verification so a login for an unknown email
     * takes as long as a wrong password (no account enumeration by timing).
     */
    public void matchDummy(String raw) {
        String hash = dummyHash;
        if (hash == null) {
            hash = encoder.encode(java.util.UUID.randomUUID().toString());
            dummyHash = hash;
        }
        encoder.matches(raw == null ? "" : raw, hash);
    }
}
