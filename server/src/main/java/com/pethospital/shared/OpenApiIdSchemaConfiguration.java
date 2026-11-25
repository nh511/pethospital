package com.pethospital.shared;

import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.parameters.Parameter;
import java.math.BigDecimal;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class OpenApiIdSchemaConfiguration {
    @Bean
    OpenApiCustomizer stringIdentifierSchemas() {
        return document -> {
            Set<Schema<?>> visited = Collections.newSetFromMap(new IdentityHashMap<>());
            if (document.getComponents() != null && document.getComponents().getSchemas() != null) {
                document.getComponents().getSchemas().values().forEach(schema -> walk(schema, visited));
            }
            if (document.getPaths() != null) {
                document.getPaths().values().forEach(item -> {
                    if (item.getParameters() != null) item.getParameters().forEach(this::parameter);
                    item.readOperations().forEach(operation -> {
                        if (operation.getParameters() != null) operation.getParameters().forEach(this::parameter);
                    });
                });
            }
        };
    }

    private void parameter(Parameter parameter) {
        identifier(parameter.getName(), parameter.getSchema());
    }

    private void walk(Schema<?> schema, Set<Schema<?>> visited) {
        if (schema == null || !visited.add(schema)) return;
        if (schema.getProperties() != null) {
            schema.getProperties().forEach((name, property) -> {
                identifier(name, property);
                walk(property, visited);
            });
        }
        walk(schema.getItems(), visited);
        if (schema.getAllOf() != null) schema.getAllOf().forEach(child -> walk(child, visited));
        if (schema.getOneOf() != null) schema.getOneOf().forEach(child -> walk(child, visited));
        if (schema.getAnyOf() != null) schema.getAnyOf().forEach(child -> walk(child, visited));
        if (schema.getAdditionalProperties() instanceof Schema<?> additional) walk(additional, visited);
    }

    private void identifier(String name, Schema<?> schema) {
        if (name == null || schema == null || !(name.equals("id") || name.endsWith("Id") || name.endsWith("Ids"))) return;
        if ("array".equals(schema.getType())) {
            identifier(name, schema.getItems());
            return;
        }
        if (!"integer".equals(schema.getType()) || !"int64".equals(schema.getFormat())) return;
        boolean positive = schema.getMinimum() != null && schema.getMinimum().compareTo(BigDecimal.ZERO) >= 0;
        schema.setType("string");
        schema.setFormat(null);
        schema.setPattern(positive ? "^[1-9][0-9]*$" : "^-?[1-9][0-9]*$");
        schema.setMinimum(null);
        schema.setMaximum(null);
        schema.setExclusiveMinimum(null);
        schema.setExclusiveMaximum(null);
        schema.setMultipleOf(null);
        if (schema.getExample() instanceof Number number) schema.setExample(number.toString());
    }
}
