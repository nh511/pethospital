package com.pethospital.shared;

import com.fasterxml.jackson.core.JsonGenerator;
import com.fasterxml.jackson.databind.SerializerProvider;
import com.fasterxml.jackson.databind.ser.std.StdScalarSerializer;
import java.io.IOException;

/** Opts numeric counters out of the global string representation used for identifiers. */
public final class NumericLongSerializer extends StdScalarSerializer<Long> {
    public NumericLongSerializer() {
        super(Long.class);
    }

    @Override
    public void serialize(Long value, JsonGenerator generator, SerializerProvider provider) throws IOException {
        generator.writeNumber(value);
    }
}
