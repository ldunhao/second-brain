# syntax=docker/dockerfile:1

FROM public.ecr.aws/amazonlinux/amazonlinux:2023-minimal AS base

FROM base AS rpm-amd64
ADD https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/aws-emulator-x86_64.rpm /tmp/aws-emulator.rpm

FROM base AS rpm-arm64
ADD https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/aws-emulator-aarch64.rpm /tmp/aws-emulator.rpm

ARG TARGETARCH=amd64
FROM rpm-${TARGETARCH} AS final

RUN rpm -i /tmp/aws-emulator.rpm \
    && rm -f /tmp/aws-emulator.rpm \
    && mkdir -p /home/emulator/.aws/emulator \
    && chown -R 1000:1000 /home/emulator

USER 1000
ENV HOME=/home/emulator \
    EMULATOR_BIND_ADDRESS=0.0.0.0

EXPOSE 9297

ENTRYPOINT ["aws-emulator"]
