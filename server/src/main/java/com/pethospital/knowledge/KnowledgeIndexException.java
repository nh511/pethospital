package com.pethospital.knowledge;

public final class KnowledgeIndexException extends RuntimeException {
    private final String code;

    public KnowledgeIndexException(String code, String message) {
        super(message);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
