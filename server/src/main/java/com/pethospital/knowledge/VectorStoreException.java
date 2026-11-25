package com.pethospital.knowledge;

public final class VectorStoreException extends RuntimeException {
    private final String code;

    public VectorStoreException(String code, String message) {
        super(message);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
